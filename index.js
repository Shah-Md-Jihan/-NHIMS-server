import express from "express";
import cors from "cors";
import "dotenv/config";
import { MongoClient, ObjectId } from "mongodb";

const port = process.env.PORT || 5000;
const app = express();

app.use(cors());
app.use(express.json());

// --------------- Connect to MongoDB (Cached Client) ----------------

const uri = `mongodb+srv://${process.env.MONGODB_USER}:${process.env.MONGODB_PASSWORD}@nhims.gtpblyz.mongodb.net/`;

let client;
let clientPromise;

if (!global._mongoClientPromise) {
  client = new MongoClient(uri);
  global._mongoClientPromise = client.connect();
}
clientPromise = global._mongoClientPromise;

// Collections Helper
const getCollections = async () => {
  const connectedClient = await clientPromise;
  const db = connectedClient.db("nhims_db");
  const patientDb = connectedClient.db("user");

  return {
    doctorCollection: db.collection("doctor"),
    patientCollection: db.collection("patients"),
    patientRecordCollection: db.collection("patient_records"),
    contactCollection: db.collection("contact_messages"),
    hospitalCollection: db.collection("hospital-info"),
    prescriptionCollection: db.collection("prescriptions"),
    auditLogCollection: db.collection("audit_logs"),
    settingsCollection: db.collection("system_settings"),
    userCollection: patientDb.collection("user"),
  };
};

// ---------------- Unique ID Helpers ----------------

const padNumber = (value) => String(value).padStart(2, "0");

const makeBookingId = (patientName, order) => {
  const now = new Date();
  const initial =
    String(patientName || "").trim().charAt(0).toUpperCase() || "P";

  return `NHIMS${initial}${padNumber(now.getDate())}${padNumber(
    now.getMonth() + 1,
  )}${padNumber(order)}`;
};

const makeDoctorId = (order) => {
  const now = new Date();

  return `NHIMSDOC${padNumber(now.getDate())}${padNumber(
    now.getMonth() + 1,
  )}${padNumber(now.getHours())}${padNumber(now.getMinutes())}${padNumber(
    order,
  )}`;
};

const setUserRole = async (userId, role) => {
  if (!userId || !ObjectId.isValid(userId)) return false;
  const { userCollection } = await getCollections();

  const result = await userCollection.updateOne(
    { _id: new ObjectId(userId) },
    { $set: { role, updatedAt: new Date() } },
  );

  return result.matchedCount > 0;
};

// ------------------- Audit Log + System Settings Helpers -------------------

const VALID_ROLES = ["admin", "patient", "doctor", "hospital"];

const logAudit = async ({
  action,
  actorId = null,
  actorName = "System",
  actorRole = null,
  target = null,
  targetId = null,
  details = "",
}) => {
  try {
    const { auditLogCollection } = await getCollections();
    await auditLogCollection.insertOne({
      action,
      actorId,
      actorName,
      actorRole,
      target,
      targetId,
      details,
      createdAt: new Date().toISOString(),
    });
  } catch (err) {
    console.error("Failed to write audit log:", err);
  }
};

const getActor = (req) => ({
  actorId: req.body?.actorId ?? req.body?.reviewedBy ?? null,
  actorName: req.body?.actorName ?? "System",
  actorRole: req.body?.actorRole ?? null,
});

const SETTINGS_KEY = "system";

const defaultSettings = {
  siteName: "NHIMS",
  supportEmail: "support@nhims.gov.bd",
  supportPhone: "16263",
  appointmentSlotMinutes: 30,
  maxAdvanceBookingDays: 14,
  allowRegistrations: true,
  maintenanceMode: false,
};

const getSystemSettings = async () => {
  const { settingsCollection } = await getCollections();
  const saved = await settingsCollection.findOne({ key: SETTINGS_KEY });

  return {
    ...defaultSettings,
    ...(saved ?? {}),
    key: SETTINGS_KEY,
  };
};

const sanitizeUser = (user) => ({
  _id: user._id?.toString?.() ?? String(user._id),
  name: user.name ?? "",
  email: user.email ?? "",
  role: user.role ?? "patient",
  patientId: user.patientId ?? null,
  emailVerified: Boolean(user.emailVerified),
  image: user.image ?? "",
  createdAt: user.createdAt ?? null,
  updatedAt: user.updatedAt ?? null,
});

// ------------ Doctor Application -------------

app.post("/doctor", async (req, res) => {
  try {
    const { doctorCollection } = await getCollections();
    const doctorData = req.body;
    doctorData.createAt = new Date();
    doctorData.status = "pending";

    const doctorExits = await doctorCollection.findOne({
      userId: doctorData.userId,
    });

    if (!doctorExits) {
      const totalDoctors = await doctorCollection.countDocuments();
      doctorData.doctorId = makeDoctorId(totalDoctors + 1);

      const result = await doctorCollection.insertOne(doctorData);

      if (result.acknowledged) {
        res.send({
          success: true,
          message: "Doctor application submitted successfully",
          doctorId: doctorData.doctorId,
        });
      } else {
        res.send({
          success: false,
          message: "Doctor application submission failed",
        });
      }
    } else {
      res.send({
        success: false,
        message: "Doctor application already submitted",
      });
    }
  } catch (err) {
    console.log(err);
    res.status(500).send({ success: false, message: "Internal server error" });
  }
});

app.get("/doctors-applications", async (req, res) => {
  try {
    const { doctorCollection } = await getCollections();
    const findResult = await doctorCollection.find().toArray();
    res.send({ success: true, data: findResult });
  } catch (err) {
    res.send({
      success: false,
      message: "Failed to fetch doctor applications",
    });
  }
});

app.patch("/doctors-applications/:id", async (req, res) => {
  try {
    const { doctorCollection } = await getCollections();
    const { id } = req.params;
    const status =
      typeof req.body?.status === "string"
        ? req.body.status.toLowerCase()
        : "";

    if (!ObjectId.isValid(id)) {
      return res
        .status(400)
        .send({ success: false, message: "Invalid doctor application id" });
    }

    if (status !== "approved" && status !== "rejected" && status !== "pending") {
      return res.status(400).send({
        success: false,
        message: "Status must be approved, rejected, or pending",
      });
    }

    const objectId = new ObjectId(id);
    const updatedDoctor = await doctorCollection.findOneAndUpdate(
      { _id: objectId },
      {
        $set: {
          status,
          reviewedAt: new Date(),
          reviewedBy: req.body?.reviewedBy ?? null,
        },
      },
      { returnDocument: "after" },
    );

    if (!updatedDoctor) {
      return res
        .status(404)
        .send({ success: false, message: "Doctor application not found" });
    }

    const role = status === "approved" ? "doctor" : "patient";
    const roleUpdated = await setUserRole(updatedDoctor.userId, role);

    await logAudit({
      action: "doctor.application.status",
      ...getActor(req),
      target: "doctor_application",
      targetId: objectId.toString(),
      details: `${updatedDoctor.fullName || "Doctor"} marked ${status}${
        roleUpdated ? ` · account role set to ${role}` : ""
      }`,
    });

    return res.send({
      success: true,
      message: `Doctor application ${status}`,
      roleUpdated,
      data: updatedDoctor,
    });
  } catch (err) {
    console.error("Failed to update doctor application:", err);
    return res.status(500).send({
      success: false,
      message: "Failed to update doctor application",
    });
  }
});

// --------- Doctor Data --------

const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const yearsOfExperienceAsNumber = {
  $convert: {
    input: "$yearsOfExperience",
    to: "int",
    onError: 0,
    onNull: 0,
  },
};

app.get("/doctors", async (req, res) => {
  try {
    const { doctorCollection } = await getCollections();
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(
      50,
      Math.max(1, parseInt(req.query.limit, 10) || 6),
    );
    const skip = (page - 1) * limit;

    const conditions = [{ status: "approved" }];
    const numericConditions = [];

    const searchTokens =
      typeof req.query.search === "string"
        ? req.query.search
            .split(/[^\p{L}\p{N}]+/u)
            .filter(Boolean)
            .slice(0, 10)
        : [];

    searchTokens.forEach((token) => {
      const tokenRegex = new RegExp(escapeRegex(token), "i");
      conditions.push({
        $or: [
          { fullName: tokenRegex },
          { specialization: tokenRegex },
          { medicalQualification: tokenRegex },
        ],
      });
    });

    const specialization =
      typeof req.query.specialization === "string"
        ? req.query.specialization.trim()
        : "";
    if (specialization) {
      conditions.push({
        specialization: new RegExp(`^${escapeRegex(specialization)}$`, "i"),
      });
    }

    const hospital =
      typeof req.query.hospital === "string" ? req.query.hospital.trim() : "";
    if (hospital) {
      conditions.push({
        currentHospitalAffiliation: new RegExp(
          `^${escapeRegex(hospital)}$`,
          "i",
        ),
      });
    }

    const experience =
      typeof req.query.experience === "string" ? req.query.experience : "";
    if (experience === "0-5") {
      numericConditions.push({
        $lte: [yearsOfExperienceAsNumber, 5],
      });
    } else if (experience === "5-10") {
      numericConditions.push({
        $gt: [yearsOfExperienceAsNumber, 5],
        $lte: [yearsOfExperienceAsNumber, 10],
      });
    } else if (experience === "10+") {
      numericConditions.push({
        $gt: [yearsOfExperienceAsNumber, 10],
      });
    }

    if (req.query.availableToday === "true") {
      conditions.push({
        $or: [
          { availableToday: true },
          { availableToday: { $exists: false } },
        ],
      });
    }

    if (req.query.acceptingNewPatients === "true") {
      conditions.push({
        $or: [
          { acceptingNewPatients: true },
          { acceptingNewPatients: { $exists: false } },
        ],
      });
    }

    const charge =
      typeof req.query.charge === "string" ? req.query.charge : "";
    const chargeConditions = {
      free: { $eq: 0 },
      upTo500: { $lte: 500 },
      upTo1000: { $lte: 1000 },
    };
    const chargeCondition = chargeConditions[charge];
    if (chargeCondition) {
      const [operator, value] = Object.entries(chargeCondition)[0];
      numericConditions.push({
        [operator]: [{ $ifNull: ["$consultationCharge", 0] }, value],
      });
    }

    if (req.query.rating === "4.5+") {
      numericConditions.push({
        $gte: [{ $ifNull: ["$rating", 4.9] }, 4.5],
      });
    }

    if (numericConditions.length > 0) {
      conditions.push({
        $expr:
          numericConditions.length === 1
            ? numericConditions[0]
            : { $and: numericConditions },
      });
    }

    const query = { $and: conditions };
    const sort = typeof req.query.sort === "string" ? req.query.sort : "";
    const pipeline = [{ $match: query }];

    if (sort === "experience") {
      pipeline.push({
        $addFields: { sortValue: yearsOfExperienceAsNumber },
      });
      pipeline.push({ $sort: { sortValue: -1, _id: 1 } });
    } else if (sort === "name") {
      pipeline.push({
        $addFields: { sortValue: { $toLower: "$fullName" } },
      });
      pipeline.push({ $sort: { sortValue: 1, _id: 1 } });
    }

    pipeline.push({ $skip: skip }, { $limit: limit });

    if (sort === "experience" || sort === "name") {
      pipeline.push({ $project: { sortValue: 0 } });
    }

    const [findResult, totalDoctors, hospitalNames] = await Promise.all([
      doctorCollection.aggregate(pipeline).toArray(),
      doctorCollection.countDocuments(query),
      doctorCollection.distinct("currentHospitalAffiliation", {
        status: "approved",
      }),
    ]);

    const totalPages = Math.ceil(totalDoctors / limit);

    const hospitals = hospitalNames
      .filter((name) => typeof name === "string" && name.trim())
      .sort();

    res.send({
      success: true,
      data: findResult,
      hospitals,
      pagination: {
        totalDoctors,
        totalPages,
        currentPage: page,
        limit,
      },
    });
  } catch (err) {
    console.log(err);
    res.status(500).send({ success: false, message: "Failed to fetch doctors data" });
  }
});

// ------------- Doctor Profile By Signed-In User ----------------

app.get("/doctors/user/:userId", async (req, res) => {
  try {
    const { doctorCollection } = await getCollections();
    const doctor = await doctorCollection.findOne({
      userId: req.params.userId,
    });

    res.send({ success: true, data: doctor });
  } catch (err) {
    console.log(err);
    res.status(500).send({ success: false, message: "Failed to fetch doctor profile" });
  }
});

// --------------------- Doctors Details --------------------------

app.get("/doctors/:id", async (req, res) => {
  try {
    const { doctorCollection } = await getCollections();
    const { id } = req.params;
    const query = { _id: new ObjectId(id), status: "approved" };

    const result = await doctorCollection.findOne(query);

    res.send({ success: true, message: "Success", data: result });
  } catch (err) {
    res.status(500).send({ success: false, message: "Failed to fetch doctors data" });
  }
});

// ----------------- Patient Data -----------------

app.get("/patients", async (req, res) => {
  try {
    const { userCollection } = await getCollections();
    const findResult = await userCollection.find({ role: "patient" }).toArray();
    res.send({ success: true, data: findResult });
  } catch (err) {
    res.status(500).send({ success: false, message: "Failed to fetch patients data" });
  }
});

// ------------------- Booking Data --------------------------

app.post("/booking", async (req, res) => {
  try {
    const { patientCollection } = await getCollections();
    const bookingData = req.body;
    const now = new Date().toISOString();

    const totalBookings = await patientCollection.countDocuments();

    const newBooking = {
      ...bookingData,
      bookingId: makeBookingId(bookingData.patientName, totalBookings + 1),
      status: "pending",
      createdAt: now,
      updatedAt: now,
    };

    const result = await patientCollection.insertOne(newBooking);

    if (result.acknowledged) {
      await logAudit({
        action: "booking.created",
        actorId: bookingData.patient ?? null,
        actorName: bookingData.patientName || "Patient",
        actorRole: "patient",
        target: "booking",
        targetId: result.insertedId.toString(),
        details: `Appointment ${newBooking.bookingId} requested`,
      });

      res.send({
        success: true,
        message: "Booking Success",
        data: { ...newBooking, _id: result.insertedId },
      });
    } else {
      res.send({ success: false, message: "Booking Failed" });
    }
  } catch (err) {
    console.log(err);
    res.status(500).send({ success: false, message: "Failed to booking" });
  }
});

app.get("/bookings/:id", async (req, res) => {
  try {
    const { patientCollection } = await getCollections();
    const { id } = req.params;

    if (!ObjectId.isValid(id)) {
      return res.status(400).send({
        success: false,
        message: "Invalid booking id",
      });
    }

    const booking = await patientCollection.findOne({
      _id: new ObjectId(id),
    });

    if (!booking) {
      return res.status(404).send({
        success: false,
        message: "Booking not found",
      });
    }

    res.send({ success: true, message: "Booking fetched", data: booking });
  } catch (err) {
    console.log(err);
    res.status(500).send({
      success: false,
      message: "Failed to fetch booking",
    });
  }
});

// ------------------------ My Patient -------------------

app.get("/my-patients/:id", async (req, res) => {
  try {
    const { patientCollection } = await getCollections();
    const id = req.params.id;

    const patients = await patientCollection.find({ doctorId: id }).toArray();

    res.send({ success: true, message: "Patients data fetched", data: patients });
  } catch (err) {
    res.status(500).send({ success: false, message: "Patient data load failed" });
  }
});

app.patch("/my-patients/:id/status", async (req, res) => {
  try {
    const { patientCollection } = await getCollections();
    const { id } = req.params;
    const { status, doctorId } = req.body;

    if (status !== "approved" && status !== "rejected") {
      return res.status(400).send({
        success: false,
        message: "Status must be approved or rejected",
      });
    }

    if (!ObjectId.isValid(id)) {
      return res.status(400).send({
        success: false,
        message: "Invalid patient id",
      });
    }

    const filter = { _id: new ObjectId(id) };
    if (doctorId) filter.doctorId = doctorId;

    const updated = await patientCollection.findOneAndUpdate(
      filter,
      {
        $set: {
          status,
          updatedAt: new Date().toISOString(),
        },
      },
      { returnDocument: "after" },
    );

    if (!updated) {
      return res.status(404).send({
        success: false,
        message: "Patient booking not found",
      });
    }

    await logAudit({
      action: "booking.status",
      ...getActor(req),
      target: "booking",
      targetId: updated._id.toString(),
      details: `Appointment ${updated.bookingId || updated._id} marked ${status}`,
    });

    res.send({
      success: true,
      message: `Patient ${status}`,
      data: updated,
    });
  } catch (err) {
    console.log(err);
    res.status(500).send({
      success: false,
      message: "Failed to update patient status",
    });
  }
});

// ------------- Shared Patient Records (All Doctors) ----------

app.get("/patient-records/:patientId", async (req, res) => {
  try {
    const { patientRecordCollection } = await getCollections();
    const record = await patientRecordCollection.findOne({
      patientId: req.params.patientId,
    });

    res.send({
      success: true,
      data: record ?? {
        patientId: req.params.patientId,
        tests: [],
        notes: [],
      },
    });
  } catch (err) {
    console.log(err);
    res.status(500).send({
      success: false,
      message: "Failed to fetch patient records",
    });
  }
});

app.post("/patient-records/:patientId/tests", async (req, res) => {
  try {
    const { patientRecordCollection } = await getCollections();
    const { name, result, reportUrl, doctorId, doctorName } = req.body;

    if (!name || !name.trim()) {
      return res.status(400).send({
        success: false,
        message: "Test name is required",
      });
    }

    const test = {
      _id: new ObjectId(),
      name: name.trim(),
      result: typeof result === "string" ? result.trim() : "",
      reportUrl: typeof reportUrl === "string" ? reportUrl.trim() : "",
      doctorId: doctorId ?? null,
      doctorName: doctorName ?? "",
      createdAt: new Date().toISOString(),
    };

    const record = await patientRecordCollection.findOneAndUpdate(
      { patientId: req.params.patientId },
      {
        $set: {
          patientId: req.params.patientId,
          updatedAt: new Date().toISOString(),
        },
        $push: { tests: test },
        $setOnInsert: { notes: [] },
      },
      { upsert: true, returnDocument: "after" },
    );

    res.send({
      success: true,
      message: "Test added",
      data: record,
    });
  } catch (err) {
    console.log(err);
    res.status(500).send({
      success: false,
      message: "Failed to add test",
    });
  }
});

app.post("/patient-records/:patientId/notes", async (req, res) => {
  try {
    const { patientRecordCollection } = await getCollections();
    const { text, doctorId, doctorName } = req.body;

    if (!text || !text.trim()) {
      return res.status(400).send({
        success: false,
        message: "Patient information is required",
      });
    }

    const note = {
      _id: new ObjectId(),
      text: text.trim(),
      doctorId: doctorId ?? null,
      doctorName: doctorName ?? "",
      createdAt: new Date().toISOString(),
    };

    const record = await patientRecordCollection.findOneAndUpdate(
      { patientId: req.params.patientId },
      {
        $set: {
          patientId: req.params.patientId,
          updatedAt: new Date().toISOString(),
        },
        $push: { notes: note },
        $setOnInsert: { tests: [] },
      },
      { upsert: true, returnDocument: "after" },
    );

    res.send({
      success: true,
      message: "Patient information added",
      data: record,
    });
  } catch (err) {
    console.log(err);
    res.status(500).send({
      success: false,
      message: "Failed to add patient information",
    });
  }
});

// ------------- Patient History From Bookings ------------------

app.get("/patient-history/:patientId", async (req, res) => {
  try {
    const { patientCollection } = await getCollections();
    const bookings = await patientCollection
      .find({ patient: req.params.patientId })
      .sort({ bookingDate: -1, createdAt: -1 })
      .toArray();

    res.send({
      success: true,
      message: "Patient history fetched",
      data: bookings,
    });
  } catch (err) {
    console.log(err);
    res.status(500).send({
      success: false,
      message: "Failed to fetch patient history",
    });
  }
});

// --------- Medical Records Stored On The Booking --------------

app.patch("/bookings/:id/medical", async (req, res) => {
  try {
    const { patientCollection } = await getCollections();
    const { id } = req.params;
    const {
      currentSituation,
      test,
      customFields,
      doctorId,
      doctorName,
    } = req.body;

    if (!ObjectId.isValid(id)) {
      return res.status(400).send({
        success: false,
        message: "Invalid booking id",
      });
    }

    const now = new Date().toISOString();
    const update = {
      $set: {
        "medical.updatedAt": now,
        updatedAt: now,
      },
    };
    let hasRecord = false;

    if (
      typeof currentSituation === "string" &&
      currentSituation.trim().length > 0
    ) {
      update.$set["medical.currentSituation"] = currentSituation.trim();
      hasRecord = true;
    }

    if (
      test &&
      typeof test === "object" &&
      typeof test.name === "string" &&
      test.name.trim().length > 0
    ) {
      const newTest = {
        _id: new ObjectId(),
        name: test.name.trim(),
        result: typeof test.result === "string" ? test.result.trim() : "",
        reportUrl:
          typeof test.reportUrl === "string" ? test.reportUrl.trim() : "",
        addedBy: {
          doctorId: doctorId ?? null,
          doctorName: doctorName ?? "",
        },
        createdAt: now,
      };

      update.$push = {
        ...(update.$push ?? {}),
        "medical.tests": { $each: [newTest] },
      };
      hasRecord = true;
    }

    if (Array.isArray(customFields)) {
      const fields = customFields
        .filter(
          (field) =>
            field &&
            typeof field.label === "string" &&
            field.label.trim().length > 0,
        )
        .map((field) => ({
          _id: new ObjectId(),
          label: field.label.trim(),
          value: typeof field.value === "string" ? field.value.trim() : "",
          addedBy: {
            doctorId: doctorId ?? null,
            doctorName: doctorName ?? "",
          },
          createdAt: now,
        }));

      if (fields.length > 0) {
        update.$push = {
          ...(update.$push ?? {}),
          "medical.customFields": { $each: fields },
        };
        hasRecord = true;
      }
    }

    if (!hasRecord) {
      return res.status(400).send({
        success: false,
        message: "Add at least one medical record",
      });
    }

    const filter = { _id: new ObjectId(id) };
    if (doctorId) filter.doctorId = doctorId;

    const updated = await patientCollection.findOneAndUpdate(filter, update, {
      returnDocument: "after",
    });

    if (!updated) {
      return res.status(404).send({
        success: false,
        message: "Booking not found for this doctor",
      });
    }

    await logAudit({
      action: "medical.updated",
      ...getActor(req),
      target: "booking",
      targetId: updated._id.toString(),
      details: `Medical records updated for ${
        updated.patientName || updated.bookingId || updated._id
      }`,
    });

    res.send({
      success: true,
      message: "Medical records updated",
      data: updated,
    });
  } catch (err) {
    console.log(err);
    res.status(500).send({
      success: false,
      message: "Failed to update medical records",
    });
  }
});

// ---------------------- Contact Messages -----------------------

app.post("/contact", async (req, res) => {
  try {
    const { contactCollection } = await getCollections();
    const { name, email, subject, message } = req.body;

    if (
      !name ||
      !name.trim() ||
      !email ||
      !email.trim() ||
      !message ||
      !message.trim()
    ) {
      return res.status(400).send({
        success: false,
        message: "Name, email, and message are required",
      });
    }

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      return res.status(400).send({
        success: false,
        message: "Enter a valid email address",
      });
    }

    const result = await contactCollection.insertOne({
      name: name.trim(),
      email: email.trim(),
      subject: typeof subject === "string" ? subject.trim() : "",
      message: message.trim(),
      createdAt: new Date().toISOString(),
    });

    if (!result.acknowledged) {
      return res.status(500).send({
        success: false,
        message: "Could not save your message",
      });
    }

    res.send({
      success: true,
      message: "Message received. Our team will get back to you soon.",
    });
  } catch (err) {
    console.log(err);
    res.status(500).send({
      success: false,
      message: "Failed to send your message",
    });
  }
});

// --------------------- Hospital Info ---------------------

app.post("/hospitals", async (req, res) => {
  try {
    const { hospitalCollection } = await getCollections();
    const randomNum = Math.floor(Math.random() * 1000000).toString().padStart(6, "0");
    const timeStamp = Date.now().toString().slice(-6);
    const hospitalId = `NHIMS${randomNum}${timeStamp}`;

    const hospitalData = {
      ...req.body,
      hospitalId,
      status: "pending",
      createdAt: new Date(),
    };

    const result = await hospitalCollection.insertOne(hospitalData);
    if (result.acknowledged) {
      res.send({ success: true, message: "Hospital registration successful" });
    } else {
      res.send({ success: false, message: "Hospital registration failed" });
    }
  } catch (err) {
    res.status(500).send({ success: false, message: "Failed to hospital registration" });
  }
});

// ----------------------------- Hospital For Admin ---------------------------

app.get("/hospitals-registration", async (req, res) => {
  try {
    const { hospitalCollection } = await getCollections();
    const findResult = await hospitalCollection.find().toArray();
    res.send({
      success: true,
      message: "Hospital registration data fetched successfully",
      data: findResult,
    });
  } catch (err) {
    res.status(500).send({
      success: false,
      message: "Failed to fetch hospital registration data",
    });
  }
});

app.patch("/hospitals-registration/:id", async (req, res) => {
  try {
    const { hospitalCollection, userCollection } = await getCollections();
    const { id } = req.params;
    const status =
      typeof req.body?.status === "string" ? req.body.status.toLowerCase() : "";

    if (!ObjectId.isValid(id)) {
      return res
        .status(400)
        .send({ success: false, message: "Invalid hospital registration id" });
    }

    if (status !== "approved" && status !== "rejected") {
      return res.status(400).send({
        success: false,
        message: "Status must be either approved or rejected",
      });
    }

    const objectId = new ObjectId(id);
    const updateResult = await hospitalCollection.updateOne(
      { _id: objectId },
      {
        $set: {
          status,
          reviewedAt: new Date(),
          reviewedBy: req.body?.reviewedBy ?? null,
        },
      },
    );

    if (updateResult.matchedCount === 0) {
      return res
        .status(404)
        .send({ success: false, message: "Hospital registration not found" });
    }

    const updatedHospital = await hospitalCollection.findOne({ _id: objectId });

    if (updatedHospital?.userId) {
      if (status === "approved") {
        await setUserRole(updatedHospital.userId, "hospital");
      } else if (ObjectId.isValid(updatedHospital.userId)) {
        await userCollection.updateOne(
          { _id: new ObjectId(updatedHospital.userId), role: "hospital" },
          { $set: { role: "patient", updatedAt: new Date() } },
        );
      }
    }

    await logAudit({
      action: "hospital.registration.status",
      ...getActor(req),
      target: "hospital_registration",
      targetId: objectId.toString(),
      details: `${updatedHospital?.hospitalName || "Hospital"} marked ${status}`,
    });

    return res.send({
      success: true,
      message: `Hospital registration ${status}`,
      data: updatedHospital,
    });
  } catch (err) {
    console.error("Failed to update hospital registration:", err);
    return res.status(500).send({
      success: false,
      message: "Failed to update hospital registration",
    });
  }
});

// --------------------------- Hospital Data ----------------

app.get("/hospitals", async (req, res) => {
  try {
    const { hospitalCollection } = await getCollections();
    const findResult = await hospitalCollection
      .find({ status: "approved" })
      .toArray();
    res.send({
      success: true,
      message: "Hospital data fetched successfully",
      data: findResult,
    });
  } catch (err) {
    res.status(500).send({ success: false, message: "Failed to fetch hospital data" });
  }
});

// ------------------- Patient Lookup By Readable ID -----------------

app.get("/patient-history-by-id/:patientId", async (req, res) => {
  try {
    const {
      userCollection,
      patientCollection,
      patientRecordCollection,
      prescriptionCollection,
    } = await getCollections();
    const code = String(req.params.patientId || "").trim();

    if (!code) {
      return res
        .status(400)
        .send({ success: false, message: "Patient id is required" });
    }

    let user = await userCollection.findOne({ patientId: code });

    if (!user) {
      user = await userCollection.findOne({
        patientId: new RegExp(`^${escapeRegex(code)}$`, "i"),
      });
    }

    if (!user) {
      return res
        .status(404)
        .send({ success: false, message: "No patient found with that id" });
    }

    const patientUserId = user._id.toString();
    const [bookings, record, prescriptions] = await Promise.all([
      patientCollection
        .find({ patient: patientUserId })
        .sort({ bookingDate: -1, createdAt: -1 })
        .toArray(),
      patientRecordCollection.findOne({ patientId: patientUserId }),
      prescriptionCollection
        .find({ patientId: patientUserId })
        .sort({ createdAt: -1 })
        .toArray(),
    ]);

    return res.send({
      success: true,
      message: "Patient history fetched",
      data: {
        patient: {
          _id: patientUserId,
          patientId: user.patientId ?? null,
          name: user.name ?? "",
          email: user.email ?? "",
          image: user.image ?? "",
          phone: user.phone ?? null,
        },
        bookings,
        records: record ?? { patientId: patientUserId, tests: [], notes: [] },
        prescriptions,
      },
    });
  } catch (err) {
    console.error("Failed to search patient history:", err);
    return res
      .status(500)
      .send({ success: false, message: "Failed to search patient history" });
  }
});

// ----------------------- E-Prescriptions ----------------------

const normalizeMedicines = (medicines) => {
  if (!Array.isArray(medicines)) return [];

  return medicines
    .filter(
      (medicine) =>
        medicine && typeof medicine.name === "string" && medicine.name.trim(),
    )
    .map((medicine) => ({
      _id: new ObjectId(),
      name: medicine.name.trim(),
      dosage:
        typeof medicine.dosage === "string" ? medicine.dosage.trim() : "",
      eatRule:
        typeof medicine.eatRule === "string" ? medicine.eatRule.trim() : "",
      duration:
        typeof medicine.duration === "string" ? medicine.duration.trim() : "",
      notes: typeof medicine.notes === "string" ? medicine.notes.trim() : "",
    }));
};

app.post("/prescriptions", async (req, res) => {
  try {
    const { prescriptionCollection } = await getCollections();
    const {
      bookingId,
      patientId,
      patientName,
      doctorId,
      doctorName,
      diagnosis,
      advice,
    } = req.body;

    if (!patientId || !doctorId) {
      return res.status(400).send({
        success: false,
        message: "Patient and doctor are required",
      });
    }

    const medicines = normalizeMedicines(req.body.medicines);

    if (medicines.length === 0) {
      return res.status(400).send({
        success: false,
        message: "Add at least one medicine",
      });
    }

    const now = new Date().toISOString();
    const prescription = {
      bookingId: bookingId ?? null,
      patientId: String(patientId),
      patientName: typeof patientName === "string" ? patientName.trim() : "",
      doctorId: String(doctorId),
      doctorName: typeof doctorName === "string" ? doctorName.trim() : "",
      diagnosis: typeof diagnosis === "string" ? diagnosis.trim() : "",
      advice: typeof advice === "string" ? advice.trim() : "",
      medicines,
      createdAt: now,
      updatedAt: now,
    };

    const result = await prescriptionCollection.insertOne(prescription);

    await logAudit({
      action: "prescription.created",
      ...getActor(req),
      target: "prescription",
      targetId: result.insertedId.toString(),
      details: `Prescription for ${patientName || patientId} by ${
        doctorName || doctorId
      }`,
    });

    return res.send({
      success: true,
      message: "Prescription saved",
      data: { ...prescription, _id: result.insertedId },
    });
  } catch (err) {
    console.error("Failed to save prescription:", err);
    return res
      .status(500)
      .send({ success: false, message: "Failed to save prescription" });
  }
});

app.get("/prescriptions/doctor/:doctorId", async (req, res) => {
  try {
    const { prescriptionCollection } = await getCollections();
    const prescriptions = await prescriptionCollection
      .find({ doctorId: req.params.doctorId })
      .sort({ createdAt: -1 })
      .toArray();

    res.send({ success: true, data: prescriptions });
  } catch (err) {
    res
      .status(500)
      .send({ success: false, message: "Failed to fetch prescriptions" });
  }
});

app.get("/prescriptions/patient/:patientId", async (req, res) => {
  try {
    const { prescriptionCollection } = await getCollections();
    const prescriptions = await prescriptionCollection
      .find({ patientId: req.params.patientId })
      .sort({ createdAt: -1 })
      .toArray();

    res.send({ success: true, data: prescriptions });
  } catch (err) {
    res
      .status(500)
      .send({ success: false, message: "Failed to fetch prescriptions" });
  }
});

// ------------------- Hospital Admin Workspace ------------------

const getHospitalForUser = async (userId) => {
  if (!userId) return null;
  const { hospitalCollection } = await getCollections();

  return (
    (await hospitalCollection.findOne({ userId, status: "approved" })) ||
    (await hospitalCollection.findOne({ userId }))
  );
};

app.get("/hospital-admin/:userId", async (req, res) => {
  try {
    const { doctorCollection, patientCollection, userCollection } =
      await getCollections();
    const hospital = await getHospitalForUser(req.params.userId);

    if (!hospital) {
      return res.status(404).send({
        success: false,
        message: "No hospital registration is linked to this account",
      });
    }

    const doctorFilter = hospital.hospitalId
      ? {
          $or: [
            { hospitalId: hospital.hospitalId },
            { currentHospitalAffiliation: hospital.hospitalName },
          ],
        }
      : { currentHospitalAffiliation: hospital.hospitalName };

    const doctors = await doctorCollection.find(doctorFilter).toArray();
    const doctorIds = doctors.map((doctor) => doctor._id.toString());

    const bookings = doctorIds.length
      ? await patientCollection
          .find({ doctorId: { $in: doctorIds } })
          .sort({ bookingDate: -1, createdAt: -1 })
          .toArray()
      : [];

    const patientUserIds = Array.from(
      new Set(bookings.map((booking) => booking.patient).filter(Boolean)),
    ).filter((id) => ObjectId.isValid(id));

    const patientUsers = patientUserIds.length
      ? await userCollection
          .find({ _id: { $in: patientUserIds.map((id) => new ObjectId(id)) } })
          .toArray()
      : [];

    const patients = patientUsers
      .map((user) => {
        const patientUserId = user._id.toString();
        const visits = bookings.filter(
          (booking) => booking.patient === patientUserId,
        );
        const latest = visits.reduce(
          (value, booking) =>
            (booking.bookingDate ?? booking.createdAt ?? "") > value
              ? booking.bookingDate ?? booking.createdAt ?? ""
              : value,
          "",
        );

        return {
          _id: patientUserId,
          patientId: user.patientId ?? null,
          name: user.name ?? "",
          email: user.email ?? "",
          image: user.image ?? "",
          phone: visits[0]?.patientPhone ?? user.phone ?? null,
          visits: visits.length,
          latestDate: latest,
        };
      })
      .sort((a, b) => b.latestDate.localeCompare(a.latestDate));

    return res.send({
      success: true,
      data: { hospital, doctors, bookings, patients },
    });
  } catch (err) {
    console.error("Failed to load hospital workspace:", err);
    return res
      .status(500)
      .send({ success: false, message: "Failed to load hospital workspace" });
  }
});

app.post("/hospital-doctors", async (req, res) => {
  try {
    const { doctorCollection } = await getCollections();
    const {
      hospitalId,
      hospitalName,
      fullName,
      specialization,
      medicalQualification,
      bmdcRegistrationNumber,
      yearsOfExperience,
      professionalPhoneNumber,
      userId,
    } = req.body;

    if (!hospitalId || !fullName || !String(fullName).trim()) {
      return res.status(400).send({
        success: false,
        message: "Hospital id and doctor name are required",
      });
    }

    const totalDoctors = await doctorCollection.countDocuments();
    const doctorData = {
      fullName: String(fullName).trim(),
      specialization:
        typeof specialization === "string" && specialization.trim()
          ? specialization.trim()
          : "General Medicine",
      medicalQualification:
        typeof medicalQualification === "string"
          ? medicalQualification.trim()
          : "",
      bmdcRegistrationNumber:
        typeof bmdcRegistrationNumber === "string"
          ? bmdcRegistrationNumber.trim()
          : "",
      yearsOfExperience: String(yearsOfExperience ?? "0"),
      professionalPhoneNumber:
        typeof professionalPhoneNumber === "string"
          ? professionalPhoneNumber.trim()
          : "",
      currentHospitalAffiliation: hospitalName ?? "",
      hospitalId,
      userId: userId ?? null,
      credentialDocuments: [],
      createAt: new Date(),
      status: "approved",
      doctorId: makeDoctorId(totalDoctors + 1),
    };

    const result = await doctorCollection.insertOne(doctorData);

    await logAudit({
      action: "hospital.doctor.added",
      ...getActor(req),
      target: "doctor",
      targetId: result.insertedId.toString(),
      details: `${doctorData.fullName} added to ${
        hospitalName || hospitalId
      }`,
    });

    return res.send({
      success: true,
      message: "Doctor added to the hospital",
      data: { ...doctorData, _id: result.insertedId },
    });
  } catch (err) {
    console.error("Failed to add hospital doctor:", err);
    return res
      .status(500)
      .send({ success: false, message: "Failed to add doctor" });
  }
});

app.delete("/hospital-doctors/:id", async (req, res) => {
  try {
    const { doctorCollection } = await getCollections();
    const { id } = req.params;
    const hospitalId =
      typeof req.query.hospitalId === "string" ? req.query.hospitalId : "";

    if (!ObjectId.isValid(id)) {
      return res
        .status(400)
        .send({ success: false, message: "Invalid doctor id" });
    }

    if (!hospitalId) {
      return res.status(400).send({
        success: false,
        message: "Hospital id is required to remove a doctor",
      });
    }

    const result = await doctorCollection.deleteOne({
      _id: new ObjectId(id),
      hospitalId,
    });

    if (result.deletedCount === 0) {
      return res.status(404).send({
        success: false,
        message: "Doctor not found for this hospital",
      });
    }

    await logAudit({
      action: "hospital.doctor.removed",
      ...getActor(req),
      target: "doctor",
      targetId: id,
      details: `Doctor removed from hospital ${hospitalId}`,
    });

    return res.send({ success: true, message: "Doctor removed" });
  } catch (err) {
    console.error("Failed to remove hospital doctor:", err);
    return res
      .status(500)
      .send({ success: false, message: "Failed to remove doctor" });
  }
});

// ------------------- Admin Workspace --------------------------

const countByStatus = (rows) => {
  const counts = { total: 0, pending: 0, approved: 0, rejected: 0 };

  rows.forEach((row) => {
    counts.total += row.count;
    const status =
      row._id === undefined || row._id === null
        ? "pending"
        : String(row._id).toLowerCase();

    if (status === "approved" || status === "rejected" || status === "pending") {
      counts[status] += row.count;
    } else {
      counts.pending += row.count;
    }
  });

  return counts;
};

const countUsersByRole = (rows) => {
  const counts = { total: 0, admin: 0, patient: 0, doctor: 0, hospital: 0 };

  rows.forEach((row) => {
    const role = row._id ?? "patient";
    counts.total += row.count;
    if (Object.prototype.hasOwnProperty.call(counts, role)) {
      counts[role] += row.count;
    }
  });

  return counts;
};

app.get("/admin/overview", async (req, res) => {
  try {
    const {
      userCollection,
      doctorCollection,
      hospitalCollection,
      patientCollection,
      prescriptionCollection,
      auditLogCollection,
    } = await getCollections();

    const [
      userRows,
      doctorRows,
      hospitalRows,
      bookingRows,
      prescriptionCount,
      recentBookings,
      recentApplications,
      recentLogs,
    ] = await Promise.all([
      userCollection
        .aggregate([{ $group: { _id: "$role", count: { $sum: 1 } } }])
        .toArray(),
      doctorCollection
        .aggregate([{ $group: { _id: "$status", count: { $sum: 1 } } }])
        .toArray(),
      hospitalCollection
        .aggregate([{ $group: { _id: "$status", count: { $sum: 1 } } }])
        .toArray(),
      patientCollection
        .aggregate([{ $group: { _id: "$status", count: { $sum: 1 } } }])
        .toArray(),
      prescriptionCollection.countDocuments(),
      patientCollection
        .find({})
        .sort({ createdAt: -1 })
        .limit(6)
        .toArray(),
      doctorCollection
        .find({})
        .sort({ createAt: -1 })
        .limit(6)
        .toArray(),
      auditLogCollection
        .find({})
        .sort({ createdAt: -1 })
        .limit(6)
        .toArray(),
    ]);

    return res.send({
      success: true,
      data: {
        users: countUsersByRole(userRows),
        doctors: countByStatus(doctorRows),
        hospitals: countByStatus(hospitalRows),
        bookings: countByStatus(bookingRows),
        prescriptions: prescriptionCount,
        recentBookings,
        recentApplications,
        recentLogs,
      },
    });
  } catch (err) {
    console.error("Failed to load admin overview:", err);
    return res
      .status(500)
      .send({ success: false, message: "Failed to load admin overview" });
  }
});

app.get("/admin/users", async (req, res) => {
  try {
    const { userCollection } = await getCollections();
    const role =
      typeof req.query.role === "string" ? req.query.role.trim() : "";
    const search =
      typeof req.query.search === "string" ? req.query.search.trim() : "";
    const limit = Math.min(
      500,
      Math.max(1, parseInt(req.query.limit, 10) || 500),
    );

    const filter = {};
    if (VALID_ROLES.includes(role)) filter.role = role;
    if (search) {
      const regex = new RegExp(escapeRegex(search), "i");
      filter.$or = [
        { name: regex },
        { email: regex },
        { patientId: regex },
      ];
    }

    const users = await userCollection
      .find(filter)
      .sort({ createdAt: -1 })
      .limit(limit)
      .toArray();

    return res.send({
      success: true,
      data: users.map(sanitizeUser),
    });
  } catch (err) {
    console.error("Failed to load users:", err);
    return res
      .status(500)
      .send({ success: false, message: "Failed to load users" });
  }
});

app.patch("/admin/users/:id/role", async (req, res) => {
  try {
    const { userCollection } = await getCollections();
    const { id } = req.params;
    const role =
      typeof req.body?.role === "string" ? req.body.role.toLowerCase() : "";

    if (!ObjectId.isValid(id)) {
      return res
        .status(400)
        .send({ success: false, message: "Invalid user id" });
    }

    if (!VALID_ROLES.includes(role)) {
      return res.status(400).send({
        success: false,
        message: "Role must be admin, patient, doctor, or hospital",
      });
    }

    const objectId = new ObjectId(id);
    const existing = await userCollection.findOne({ _id: objectId });

    if (!existing) {
      return res
        .status(404)
        .send({ success: false, message: "User not found" });
    }

    await userCollection.updateOne(
      { _id: objectId },
      { $set: { role, updatedAt: new Date() } },
    );

    await logAudit({
      action: "user.role.updated",
      ...getActor(req),
      target: "user",
      targetId: objectId.toString(),
      details: `${existing.name || existing.email || "User"} role changed from ${
        existing.role || "patient"
      } to ${role}`,
    });

    const updated = await userCollection.findOne({ _id: objectId });

    return res.send({
      success: true,
      message: `Role updated to ${role}`,
      data: updated ? sanitizeUser(updated) : null,
    });
  } catch (err) {
    console.error("Failed to update user role:", err);
    return res
      .status(500)
      .send({ success: false, message: "Failed to update user role" });
  }
});

app.get("/admin/audit-logs", async (req, res) => {
  try {
    const { auditLogCollection } = await getCollections();
    const limit = Math.min(
      200,
      Math.max(1, parseInt(req.query.limit, 10) || 100),
    );
    const action =
      typeof req.query.action === "string" ? req.query.action.trim() : "";

    const filter = action ? { action } : {};
    const logs = await auditLogCollection
      .find(filter)
      .sort({ createdAt: -1 })
      .limit(limit)
      .toArray();

    return res.send({ success: true, data: logs });
  } catch (err) {
    console.error("Failed to load audit logs:", err);
    return res
      .status(500)
      .send({ success: false, message: "Failed to load audit logs" });
  }
});

app.get("/admin/settings", async (req, res) => {
  try {
    const settings = await getSystemSettings();
    return res.send({ success: true, data: settings });
  } catch (err) {
    console.error("Failed to load settings:", err);
    return res
      .status(500)
      .send({ success: false, message: "Failed to load settings" });
  }
});

app.patch("/admin/settings", async (req, res) => {
  try {
    const { settingsCollection } = await getCollections();
    const body = req.body ?? {};
    const updates = {};

    if (typeof body.siteName === "string" && body.siteName.trim()) {
      updates.siteName = body.siteName.trim();
    }
    if (typeof body.supportEmail === "string") {
      updates.supportEmail = body.supportEmail.trim();
    }
    if (typeof body.supportPhone === "string") {
      updates.supportPhone = body.supportPhone.trim();
    }
    if (body.appointmentSlotMinutes !== undefined) {
      const value = Number(body.appointmentSlotMinutes);
      if (Number.isFinite(value) && value >= 5 && value <= 120) {
        updates.appointmentSlotMinutes = Math.round(value);
      }
    }
    if (body.maxAdvanceBookingDays !== undefined) {
      const value = Number(body.maxAdvanceBookingDays);
      if (Number.isFinite(value) && value >= 1 && value <= 365) {
        updates.maxAdvanceBookingDays = Math.round(value);
      }
    }
    if (typeof body.allowRegistrations === "boolean") {
      updates.allowRegistrations = body.allowRegistrations;
    }
    if (typeof body.maintenanceMode === "boolean") {
      updates.maintenanceMode = body.maintenanceMode;
    }

    if (Object.keys(updates).length === 0) {
      return res
        .status(400)
        .send({ success: false, message: "No valid settings to update" });
    }

    const now = new Date().toISOString();
    await settingsCollection.updateOne(
      { key: SETTINGS_KEY },
      {
        $set: {
          ...updates,
          updatedAt: now,
          updatedBy: body.updatedBy ?? null,
        },
      },
      { upsert: true },
    );

    await logAudit({
      action: "settings.updated",
      ...getActor(req),
      target: "system_settings",
      targetId: SETTINGS_KEY,
      details: `Updated ${Object.keys(updates).join(", ")}`,
    });

    const settings = await getSystemSettings();

    return res.send({
      success: true,
      message: "Settings saved",
      data: settings,
    });
  } catch (err) {
    console.error("Failed to save settings:", err);
    return res
      .status(500)
      .send({ success: false, message: "Failed to save settings" });
  }
});

app.get("/bookings", async (req, res) => {
  try {
    const { patientCollection } = await getCollections();
    const limit = Math.min(
      500,
      Math.max(1, parseInt(req.query.limit, 10) || 200),
    );
    const bookings = await patientCollection
      .find({})
      .sort({ createdAt: -1 })
      .limit(limit)
      .toArray();

    return res.send({ success: true, data: bookings });
  } catch (err) {
    console.error("Failed to load bookings:", err);
    return res
      .status(500)
      .send({ success: false, message: "Failed to load bookings" });
  }
});

// Local Development
if (process.env.NODE_ENV !== "production") {
  app.listen(port, () => {
    console.log(`Server is running on port ${port}`);
  });
}

export default app;