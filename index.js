import express from "express";
import cors from "cors";
import "dotenv/config";
import { MongoClient, ObjectId } from "mongodb";

const port = process.env.PORT || 5000;

const app = express();

app.use(cors());
app.use(express.json());

// --------------- connect to database ----------------

const client = new MongoClient(
  `mongodb+srv://${process.env.MONGODB_USER}:${process.env.MONGODB_PASSWORD}@nhims.gtpblyz.mongodb.net/`,
);

export async function connectToMongoDB() {
  try {
    await client.connect();
    console.log("You successfully connected to MongoDB!");
    return client;
  } catch (err) {
    console.dir(err);
  }
}

const database = await connectToMongoDB();

const db = client.db("nhims_db");
const doctorCollection = db.collection("doctor");
const patientCollection = db.collection("patients");
const patientRecordCollection = db.collection("patient_records");
const contactCollection = db.collection("contact_messages");

const hospitalCollection = db.collection("hospital-info")

const patientDb = client.db("user");
const userCollection = patientDb.collection("user");

// ---------------- unique id helpers ----------------

// Adds a leading zero when a number has only one digit (5 -> "05").
const padNumber = (value) => String(value).padStart(2, "0");

// Booking id = NHIMS + patient initial + day + month + order.
// Example: Rahim books as the 3rd patient on 5 December -> NHIMSR051203
const makeBookingId = (patientName, order) => {
  const now = new Date();
  const initial =
    String(patientName || "").trim().charAt(0).toUpperCase() || "P";

  return `NHIMS${initial}${padNumber(now.getDate())}${padNumber(
    now.getMonth() + 1,
  )}${padNumber(order)}`;
};

// Doctor id = NHIMSDOC + day + month + hour + minute + order.
// Example: 3rd doctor registers on 5 December at 14:30 -> NHIMSDOC0512143003
const makeDoctorId = (order) => {
  const now = new Date();

  return `NHIMSDOC${padNumber(now.getDate())}${padNumber(
    now.getMonth() + 1,
  )}${padNumber(now.getHours())}${padNumber(now.getMinutes())}${padNumber(
    order,
  )}`;
};

// app.get("/", (req, res) => {
//   res.send("testing");
// });

// ------------ doctor application -------------

app.post("/doctor", async (req, res) => {
  try {
    const doctorData = req.body;
    const createAt = new Date();
    const status = "pending";
    doctorData.createAt = createAt;
    doctorData.status = status;

    const doctorExits = await doctorCollection.findOne({
      userId: doctorData.userId,
    });

    if (!doctorExits) {
      // Give the new doctor a readable id that starts from 1.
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
  }
});

// doctor application data

app.get("/doctors-applications", async (req, res) => {
  try {
    const findResult = await doctorCollection.find().toArray();
    res.send({ success: true, data: findResult });
  } catch (err) {
    res.send({
      success: false,
      message: "Failed to fetch doctor applications",
    });
  }
});

// --------- doctor data --------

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
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(
      50,
      Math.max(1, parseInt(req.query.limit, 10) || 6),
    );
    const skip = (page - 1) * limit;

    const conditions = [{ status: "approved" }];
    const numericConditions = [];

    // Split the query on spaces/punctuation and match each word separately so
    // "Dr. Sumon", "dr.sumon" and "Dr.Sumon" all find the same doctor.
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

    // Availability is optional in the doctor document; doctors without the
    // field keep matching so existing records are not hidden.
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

    // The filter panel shows every hospital, not only the ones on this page.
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
    res.send({ success: false, message: "Failed to fetch doctors data" });
  }
});

// ------------- doctor profile by signed-in user ----------------

app.get("/doctors/user/:userId", async (req, res) => {
  try {
    const doctor = await doctorCollection.findOne({
      userId: req.params.userId,
    });

    res.send({ success: true, data: doctor });
  } catch (err) {
    console.log(err);
    res.send({ success: false, message: "Failed to fetch doctor profile" });
  }
});

// --------------------- doctors details --------------------------

app.get("/doctors/:id", async (req, res) => {
  try {
    const { id } = await req.params;
    const query = { _id: new ObjectId(id), status: "approved" };

    const result = await doctorCollection.findOne(query);

    res.send({success:true, message:"Success" , data:result});

  } catch (err) {
    res.send({ success: false, message: "Failed to fetch doctors data" });
  }
});

// ----------------- Patient data -----------------

app.get("/patients", async (req, res) => {
  try {
    const findResult = await userCollection.find({ role: "patient" }).toArray();
    res.send({ success: true, data: findResult });
  } catch (err) {
    res.send({ success: false, message: "Failed to fetch patients data" });
  }
});


// ------------------- booking data --------------------------

app.post("/booking", async (req, res) => {
  try {
    const bookingData = req.body;
    const now = new Date().toISOString();

    // The order number keeps the ids unique: total bookings + 1.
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
      // The saved booking is sent back so the patient can open the summary.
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

// One booking, used by the patient appointment summary page.
app.get("/bookings/:id", async (req, res) => {
  try {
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


// ------------------------ mypatient -------------------


app.get("/my-patients/:id", async (req, res) => {
  try {
    const id = req.params.id;

    const patients = await patientCollection.find({ doctorId: id }).toArray();

    res.send({ success: true, message: "Patients data fetched", data: patients });
  } catch (err) {
    res.send({ success: false, message: "Patient data load failed" });
  }
});

// ------------------- approve / reject patient ----------------

app.patch("/my-patients/:id/status", async (req, res) => {
  try {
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

// ------------- shared patient records (all doctors) ----------

app.get("/patient-records/:patientId", async (req, res) => {
  try {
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
    const { name, result, doctorId, doctorName } = req.body;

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

// ------------- patient history from bookings ------------------
// All visits for one patient, across every doctor, newest first.

app.get("/patient-history/:patientId", async (req, res) => {
  try {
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

// --------- medical records stored on the booking --------------
// Adds/updates the doctor's notes, tests, and custom fields on one
// existing booking document. Other doctors' bookings are read-only.

app.patch("/bookings/:id/medical", async (req, res) => {
  try {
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

// ---------------------- contact messages -----------------------

app.post("/contact", async (req, res) => {
  try {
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


// --------------------- hospital info ---------------------

app.post("/hospitals", async(req , res) =>{
  try{ 

    const randomNum = Math.floor(Math.random() * 1000000).toString().padStart(6, '0');
    const timeStamp = Date.now().toString().slice(-6);
    const hospitalId = `NHIMS${randomNum}${timeStamp}`;

    // 2. Prepare payload without mutating req.body directly
    const hospitalData = {
      ...req.body,
      hospitalId,
      status: "pending",
      createdAt: new Date()
    };

    const result = await hospitalCollection.insertOne(hospitalData);
    console.log(result)
    if(result.acknowledged){
      res.send({success:true, message:"Hospital registration successful"})
    }else{
      res.send({success:false, message:"Hospital registration failed"})
    }

  }catch(err){
    res.send({success:false, message:"Failed to hospital registration"})
  }
})



// ----------------------------- hospital for admin ---------------------------

app.get("/hospitals-registration", async(req , res) =>{

  try{

     const findResult = await hospitalCollection.find().toArray();
     res.send({success:true, message:"Hospital registration data fetched successfully", data:findResult})

  }catch(err){
    res.send({success:false, message:"Failed to fetch hospital registration data"})
  }

})
  


app.listen(port, () => {
  console.log("server is running");
});
