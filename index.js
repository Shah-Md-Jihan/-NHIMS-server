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

const patientDb = client.db("user");
const userCollection = patientDb.collection("user");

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
      const result = await doctorCollection.insertOne(doctorData);

      if (result.acknowledged) {
        res.send({
          success: true,
          message: "Doctor application submitted successfully",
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

    const [findResult, totalDoctors] = await Promise.all([
      doctorCollection.aggregate(pipeline).toArray(),
      doctorCollection.countDocuments(query),
    ]);

    const totalPages = Math.ceil(totalDoctors / limit);

    res.send({
      success: true,
      data: findResult,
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

app.post("/booking" , async(req , res) =>{
  try{

    const patientInfo = req.body;
    patientInfo.status = "pending"

    const insertPatient = patientCollection.insertOne(patientInfo);

    if(insertPatient.acknowledged){
      res.send({success:true, message:"Booking Success"});
    }else{
      res.send({success:false, message:"Booking Failed"})
    }
  


  }catch(err){
    res.send({success:false, message:"Failed to booking" })
  }
})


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


app.listen(port, () => {
  console.log("server is running");
});
