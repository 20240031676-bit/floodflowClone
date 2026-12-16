const { MongoClient, Binary } = require("mongodb");

const BATCH_SIZE = 500;

let client = null;
let db = null;
let connectPromise = null;

function databaseNameFromUri(uri) {
  try {
    const parsed = new URL(uri);
    const name = parsed.pathname.replace(/^\//, "").split("/")[0];
    return name || "floodflow";
  } catch {
    return "floodflow";
  }
}

function requireDb() {
  if (!db) throw new Error("Database not connected. Call connect() before using the database.");
  return db;
}

function chunk(items, size) {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

function nullableId(value, validIds) {
  if (value === null || value === undefined) return null;
  const id = Number(value);
  return validIds.has(id) ? id : null;
}

function toBinary(data) {
  if (data == null) return null;
  const buffer = Buffer.isBuffer(data) ? data : Buffer.from(data);
  return new Binary(buffer);
}

function fromBinary(value) {
  if (value == null) return Buffer.alloc(0);
  if (Buffer.isBuffer(value)) return value;
  if (value instanceof Binary) return Buffer.from(value.buffer);
  if (value.buffer) return Buffer.from(value.buffer);
  return Buffer.from(value);
}

async function ensureIndexes(database) {
  async function createIndexIfNotExists(collectionName, key, options) {
    const collection = database.collection(collectionName);
    let existingIndexes = [];
    try {
      existingIndexes = await collection.indexes();
    } catch (error) {
      if (error.code !== 26 && error.codeName !== "NamespaceNotFound") throw error;
    }
    const keyPattern = JSON.stringify(key);
    const exists = existingIndexes.some(
      (idx) => JSON.stringify(idx.key) === keyPattern && idx.name !== "_id_"
    );
    if (!exists) {
      await collection.createIndex(key, options);
    }
  }

  await createIndexIfNotExists("users", { email: 1 }, { unique: true, collation: { locale: "en", strength: 2 }, name: "users_email_unique" });
  await createIndexIfNotExists("streets", { coverage_area_id: 1 }, { name: "streets_coverage_area_idx" });
  await createIndexIfNotExists("streets", { catalog_id: 1 }, { name: "streets_catalog_id_idx" });
  await createIndexIfNotExists("reports", { street_id: 1, observed_at: -1 }, { name: "reports_street_observed_idx" });
  await createIndexIfNotExists("reports", { status: 1, expires_at: 1 }, { name: "reports_status_expires_idx" });
  await createIndexIfNotExists("notifications", { user_id: 1, created_at: -1 }, { name: "notifications_user_created_idx" });
  await createIndexIfNotExists("notifications", { admin_only: 1, created_at: -1 }, { name: "notifications_admin_created_idx" });
  await createIndexIfNotExists("photos", { entity_type: 1, entity_id: 1 }, { name: "photos_entity_idx" });
  await createIndexIfNotExists("photos", { owner_id: 1 }, { name: "photos_owner_idx" });
  await createIndexIfNotExists("coverage_area_suggestions", { status: 1 }, { name: "coverage_area_suggestions_status_idx" });
  await createIndexIfNotExists("advisories", { expires_at: 1 }, { name: "advisories_expiry_idx" });
  await createIndexIfNotExists("assistance_requests", { requester_id: 1 }, { name: "assistance_requests_requester_idx" });
  await createIndexIfNotExists("assistance_requests", { status: 1 }, { name: "assistance_requests_status_idx" });
}

async function connect(uri = process.env.MONGODB_URI) {
  if (db) return db;
  if (connectPromise) return connectPromise;

  connectPromise = (async () => {
    const mongoUri = String(uri || "").trim();
    if (!mongoUri) throw new Error("MONGODB_URI is required. Set it in .env or the environment.");
    if (!/^mongodb(\+srv)?:\/\//i.test(mongoUri)) {
      throw new Error("MONGODB_URI must start with mongodb:// or mongodb+srv://");
    }

    client = new MongoClient(mongoUri, {
      serverSelectionTimeoutMS: 15000,
      connectTimeoutMS: 15000,
    });
    await client.connect();
    db = client.db(databaseNameFromUri(mongoUri));
    await ensureIndexes(db);
    return db;
  })();

  try {
    return await connectPromise;
  } catch (error) {
    connectPromise = null;
    client = null;
    db = null;
    throw error;
  }
}

function getDb() {
  return requireDb();
}

async function close() {
  connectPromise = null;
  db = null;
  if (client) {
    await client.close();
    client = null;
  }
}

async function bulkReplace(collectionName, docs) {
  const database = requireDb();
  const collection = database.collection(collectionName);
  const ids = docs.map((doc) => doc._id);

  for (const batch of chunk(docs, BATCH_SIZE)) {
    if (!batch.length) continue;
    await collection.bulkWrite(
      batch.map((doc) => ({
        replaceOne: {
          filter: { _id: doc._id },
          replacement: doc,
          upsert: true,
        },
      })),
      { ordered: false },
    );
  }

  if (ids.length) {
    await collection.deleteMany({ _id: { $nin: ids } });
  } else {
    await collection.deleteMany({});
  }
}

async function hasPersistedState() {
  const row = await requireDb().collection("app_metadata").findOne({ _id: "state_initialized", value: "1" });
  return Boolean(row);
}

function mapStreet(doc) {
  return {
    id: Number(doc.id ?? doc._id),
    name: doc.name,
    coverage_area_id: doc.coverage_area_id ?? null,
    latitude: doc.latitude ?? null,
    longitude: doc.longitude ?? null,
    segment_count: doc.segment_count || 1,
    highway_types: Array.isArray(doc.highway_types) ? doc.highway_types : [],
    way_ids: Array.isArray(doc.way_ids) ? doc.way_ids : [],
    locations: Array.isArray(doc.locations) ? doc.locations : [],
    connected_street_ids: Array.isArray(doc.connected_street_ids) ? doc.connected_street_ids : [],
    address: doc.address && typeof doc.address === "object" ? doc.address : {},
    attributes: doc.attributes && typeof doc.attributes === "object" ? doc.attributes : {},
    osm_source: doc.osm_source ?? null,
    catalog_id: doc.catalog_id ?? null,
    is_active: doc.is_active !== false,
    created_at: doc.created_at,
    flood_status: null,
  };
}

async function loadPersistedState() {
  if (!(await hasPersistedState())) return null;
  const database = requireDb();

  const [
    areas,
    users,
    suggestions,
    streets,
    reports,
    advisories,
    assistanceRequests,
    notifications,
    nextIdRow,
  ] = await Promise.all([
    database.collection("coverage_areas").find({}).sort({ _id: 1 }).toArray(),
    database.collection("users").find({}).sort({ _id: 1 }).toArray(),
    database.collection("coverage_area_suggestions").find({}).sort({ _id: 1 }).toArray(),
    database.collection("streets").find({}).sort({ _id: 1 }).toArray(),
    database.collection("reports").find({}).sort({ _id: 1 }).toArray(),
    database.collection("advisories").find({}).sort({ _id: 1 }).toArray(),
    database.collection("assistance_requests").find({}).sort({ _id: 1 }).toArray(),
    database.collection("notifications").find({}).sort({ _id: 1 }).toArray(),
    database.collection("app_metadata").findOne({ _id: "next_id" }),
  ]);

  return {
    coverageAreas: areas.map((row) => ({
      id: Number(row.id ?? row._id),
      name: row.name,
      barangay: row.barangay,
      city: row.city,
      district: row.district,
      is_coastal_riverfront: Boolean(row.is_coastal_riverfront),
      description: row.description ?? null,
      is_active: row.is_active !== false,
      created_at: row.created_at,
    })),
    coverageAreaSuggestions: suggestions.map((row) => ({
      id: Number(row.id ?? row._id),
      name: row.name,
      barangay: row.barangay,
      city: row.city,
      district: row.district,
      description: row.description ?? null,
      status: row.status,
      submitted_by: row.submitted_by ?? null,
      submitted_at: row.submitted_at,
      reviewed_by: row.reviewed_by ?? null,
      reviewed_at: row.reviewed_at ?? null,
      review_note: row.review_note ?? null,
      approved_area_id: row.approved_area_id ?? null,
    })),
    users: users.map((row) => ({
      id: Number(row.id ?? row._id),
      name: row.name,
      email: row.email,
      password: row.password,
      role: row.role,
      coverage_area_id: row.coverage_area_id ?? null,
      profile_completed: Boolean(row.profile_completed),
      age: row.age ?? null,
      sex: row.sex ?? null,
      sex_other: row.sex_other ?? null,
      barangay: row.barangay ?? null,
      city: row.city ?? null,
      address: row.address ?? null,
      prescribed_medications: row.prescribed_medications ?? null,
      profile_description: row.profile_description ?? null,
      created_at: row.created_at,
      email_verified: row.email_verified == null ? true : Boolean(row.email_verified),
      email_verification_token: row.email_verification_token ?? null,
      email_verification_expires_at: row.email_verification_expires_at ?? null,
    })),
    streets: streets.map(mapStreet),
    reports: reports.map((row) => ({
      id: Number(row.id ?? row._id),
      street_id: row.street_id,
      reporter_id: row.reporter_id ?? null,
      severity: row.severity,
      description: row.description ?? null,
      location_details: row.location_details ?? null,
      observed_at: row.observed_at,
      expires_at: row.expires_at,
      is_active: row.is_active !== false,
      status: row.status,
      verified_by: row.verified_by ?? null,
      verified_at: row.verified_at ?? null,
      verification_reason: row.verification_reason ?? null,
      resolved_at: row.resolved_at ?? null,
      created_at: row.created_at,
      updated_at: row.updated_at,
    })),
    advisories: advisories.map((row) => ({
      id: Number(row.id ?? row._id),
      title: row.title,
      message: row.message,
      advisory_type: row.advisory_type,
      level: row.level,
      coverage_area_id: row.coverage_area_id ?? null,
      created_by: row.created_by ?? null,
      starts_at: row.starts_at,
      expires_at: row.expires_at,
      is_active: row.is_active !== false,
      created_at: row.created_at,
      updated_at: row.updated_at,
    })),
    assistanceRequests: assistanceRequests.map((row) => ({
      id: Number(row.id ?? row._id),
      requester_id: row.requester_id ?? null,
      street_id: row.street_id,
      coverage_area_id: row.coverage_area_id ?? null,
      report_id: row.report_id ?? null,
      request_type: row.request_type,
      description: row.description,
      location_details: row.location_details ?? null,
      contact_number: row.contact_number,
      number_of_people: row.number_of_people,
      status: row.status,
      status_note: row.status_note ?? null,
      handled_by: row.handled_by ?? null,
      location_sharing_active: Boolean(row.location_sharing_active),
      location_latitude: row.location_latitude ?? null,
      location_longitude: row.location_longitude ?? null,
      location_updated_at: row.location_updated_at ?? null,
      created_at: row.created_at,
      updated_at: row.updated_at,
      resolved_at: row.resolved_at ?? null,
    })),
    notifications: notifications.map((row) => ({
      id: Number(row.id ?? row._id),
      user_id: row.user_id ?? null,
      admin_only: Boolean(row.admin_only),
      type: row.type,
      title: row.title,
      description: row.description,
      page: row.page ?? null,
      entity_id: row.entity_id ?? null,
      created_at: row.created_at,
      read_at: row.read_at ?? null,
    })),
    nextId: Number(nextIdRow?.value || 100),
  };
}

async function savePersistedState(state, includeStreets = false) {
  const timestamp = new Date().toISOString();
  const coverageAreas = state.coverageAreas || [];
  const coverageAreaSuggestions = state.coverageAreaSuggestions || [];
  const users = state.users || [];
  const streets = state.streets || [];
  const reports = state.reports || [];
  const advisories = state.advisories || [];
  const assistanceRequests = state.assistanceRequests || [];
  const notifications = state.notifications || [];
  const areaIds = new Set(coverageAreas.map((row) => Number(row.id)));
  const userIds = new Set(users.map((row) => Number(row.id)));
  const streetIds = new Set(streets.map((row) => Number(row.id)));
  const reportIds = new Set(reports.map((row) => Number(row.id)));

  try {
    await bulkReplace(
      "coverage_areas",
      coverageAreas.map((area) => ({
        _id: Number(area.id),
        id: Number(area.id),
        name: area.name,
        barangay: area.barangay,
        city: area.city,
        district: area.district,
        is_coastal_riverfront: Boolean(area.is_coastal_riverfront),
        description: area.description ?? null,
        is_active: area.is_active !== false,
        created_at: area.created_at || timestamp,
      })),
    );

    await bulkReplace(
      "users",
      users.map((user) => ({
        _id: Number(user.id),
        id: Number(user.id),
        name: user.name,
        email: user.email,
        password: user.password,
        role: user.role,
        coverage_area_id: nullableId(user.coverage_area_id, areaIds),
        profile_completed: Boolean(user.profile_completed),
        age: user.age ?? null,
        sex: user.sex ?? null,
        sex_other: user.sex_other ?? null,
        barangay: user.barangay ?? null,
        city: user.city ?? null,
        address: user.address ?? null,
        prescribed_medications: user.prescribed_medications ?? null,
        profile_description: user.profile_description ?? null,
        created_at: user.created_at || timestamp,
        email_verified: user.email_verified !== false,
        email_verification_token: user.email_verification_token ?? null,
        email_verification_expires_at: user.email_verification_expires_at ?? null,
      })),
    );

    if (includeStreets) {
      await bulkReplace(
        "streets",
        streets.map((street) => {
          const id = Number(street.id);
          return {
            _id: id,
            id,
            name: street.name,
            coverage_area_id: nullableId(street.coverage_area_id, areaIds),
            latitude: street.latitude ?? null,
            longitude: street.longitude ?? null,
            segment_count: street.segment_count || 1,
            highway_types: street.highway_types || [],
            way_ids: street.way_ids || [],
            locations: street.locations || [],
            connected_street_ids: (street.connected_street_ids || [])
              .map(Number)
              .filter((connectedId) => connectedId !== id && streetIds.has(connectedId)),
            address: street.address || {},
            attributes: street.attributes || {},
            osm_source: street.osm_source ?? null,
            catalog_id: street.catalog_id ?? null,
            is_active: street.is_active !== false,
            created_at: street.created_at || timestamp,
          };
        }),
      );
    }

    await bulkReplace(
      "coverage_area_suggestions",
      coverageAreaSuggestions.map((suggestion) => ({
        _id: Number(suggestion.id),
        id: Number(suggestion.id),
        name: suggestion.name,
        barangay: suggestion.barangay,
        city: suggestion.city,
        district: suggestion.district,
        description: suggestion.description ?? null,
        status: suggestion.status,
        submitted_by: nullableId(suggestion.submitted_by, userIds),
        submitted_at: suggestion.submitted_at || timestamp,
        reviewed_by: nullableId(suggestion.reviewed_by, userIds),
        reviewed_at: suggestion.reviewed_at ?? null,
        review_note: suggestion.review_note ?? null,
        approved_area_id: nullableId(suggestion.approved_area_id, areaIds),
      })),
    );

    await bulkReplace(
      "reports",
      reports.map((report) => ({
        _id: Number(report.id),
        id: Number(report.id),
        street_id: nullableId(report.street_id, streetIds),
        reporter_id: nullableId(report.reporter_id, userIds),
        severity: report.severity,
        description: report.description ?? null,
        location_details: report.location_details ?? null,
        observed_at: report.observed_at,
        expires_at: report.expires_at,
        is_active: report.is_active !== false,
        status: report.status,
        verified_by: nullableId(report.verified_by, userIds),
        verified_at: report.verified_at ?? null,
        verification_reason: report.verification_reason ?? null,
        resolved_at: report.resolved_at ?? null,
        created_at: report.created_at || timestamp,
        updated_at: report.updated_at || timestamp,
      })),
    );

    await bulkReplace(
      "advisories",
      advisories.map((advisory) => ({
        _id: Number(advisory.id),
        id: Number(advisory.id),
        title: advisory.title,
        message: advisory.message,
        advisory_type: advisory.advisory_type,
        level: advisory.level,
        coverage_area_id: nullableId(advisory.coverage_area_id, areaIds),
        created_by: nullableId(advisory.created_by, userIds),
        starts_at: advisory.starts_at,
        expires_at: advisory.expires_at,
        is_active: advisory.is_active !== false,
        created_at: advisory.created_at || timestamp,
        updated_at: advisory.updated_at || timestamp,
      })),
    );

    await bulkReplace(
      "assistance_requests",
      assistanceRequests.map((request) => ({
        _id: Number(request.id),
        id: Number(request.id),
        requester_id: nullableId(request.requester_id, userIds),
        street_id: nullableId(request.street_id, streetIds),
        coverage_area_id: nullableId(request.coverage_area_id, areaIds),
        report_id: nullableId(request.report_id, reportIds),
        request_type: request.request_type,
        description: request.description,
        location_details: request.location_details ?? null,
        contact_number: request.contact_number,
        number_of_people: request.number_of_people,
        status: request.status,
        status_note: request.status_note ?? null,
        handled_by: nullableId(request.handled_by, userIds),
        location_sharing_active: Boolean(request.location_sharing_active),
        location_latitude: request.location_latitude ?? null,
        location_longitude: request.location_longitude ?? null,
        location_updated_at: request.location_updated_at ?? null,
        created_at: request.created_at || timestamp,
        updated_at: request.updated_at || timestamp,
        resolved_at: request.resolved_at ?? null,
      })),
    );

    await bulkReplace(
      "notifications",
      notifications.map((notification) => ({
        _id: Number(notification.id),
        id: Number(notification.id),
        user_id: nullableId(notification.user_id, userIds),
        admin_only: Boolean(notification.admin_only),
        type: notification.type,
        title: notification.title,
        description: notification.description,
        page: notification.page ?? null,
        entity_id: notification.entity_id ?? null,
        created_at: notification.created_at || timestamp,
        read_at: notification.read_at ?? null,
      })),
    );

    const metadata = requireDb().collection("app_metadata");
    await metadata.updateOne(
      { _id: "next_id" },
      { $set: { value: String(state.nextId ?? 100) } },
      { upsert: true },
    );
    await metadata.updateOne(
      { _id: "state_initialized" },
      { $set: { value: "1" } },
      { upsert: true },
    );
  } catch (error) {
    console.error("Could not save application state to MongoDB:", error.message);
    throw error;
  }
}

async function nextPhotoId() {
  const metadata = requireDb().collection("app_metadata");
  const current = await metadata.findOne({ _id: "photo_id" });
  const next = Number(current?.value || 0) + 1;
  await metadata.updateOne({ _id: "photo_id" }, { $set: { value: String(next) } }, { upsert: true });
  return next;
}

async function savePhoto(entityType, entityId, ownerId, image) {
  const id = await nextPhotoId();
  const createdAt = new Date().toISOString();
  await requireDb().collection("photos").insertOne({
    _id: id,
    id,
    entity_type: entityType,
    entity_id: Number(entityId),
    owner_id: ownerId == null ? null : Number(ownerId),
    filename: image.filename,
    mime_type: image.mimeType,
    data: toBinary(image.data),
    created_at: createdAt,
  });
  return id;
}

async function listPhotos(entityType, entityId) {
  const photos = await requireDb()
    .collection("photos")
    .find({ entity_type: entityType, entity_id: Number(entityId) })
    .sort({ _id: 1 })
    .toArray();
  return photos.map((photo) => ({
    id: Number(photo.id ?? photo._id),
    filename: photo.filename,
    mime_type: photo.mime_type,
    data: fromBinary(photo.data),
    created_at: photo.created_at,
  }));
}

async function countPhotos(entityType, entityId) {
  return requireDb().collection("photos").countDocuments({
    entity_type: entityType,
    entity_id: Number(entityId),
  });
}

async function deletePhoto(entityType, entityId, photoId) {
  const result = await requireDb().collection("photos").deleteOne({
    _id: Number(photoId),
    entity_type: entityType,
    entity_id: Number(entityId),
  });
  return result.deletedCount || 0;
}

async function deletePhotosForEntity(entityType, entityId) {
  await requireDb().collection("photos").deleteMany({
    entity_type: entityType,
    entity_id: Number(entityId),
  });
}

module.exports = {
  connect,
  close,
  getDb,
  hasPersistedState,
  loadPersistedState,
  savePersistedState,
  savePhoto,
  listPhotos,
  countPhotos,
  deletePhoto,
  deletePhotosForEntity,
};
