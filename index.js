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

app.get("/doctors", async (req, res) => {
  try {
    const page = parseInt(req.query.page) || 1;
    const limit = 6;
    const skip = (page - 1) * limit;

    const query = { status: "approved" };

    // 1. Total data count calculation
    const totalDoctors = await doctorCollection.countDocuments(query);

    // 2. Fetching 6 items according to page calculation
    const findResult = await doctorCollection
      .find(query)
      .skip(skip)
      .limit(limit)
      .toArray();

    // 3. Calculating total pages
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
    res.send({ success: false, message: "Failed to fetch doctors data" });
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

    const patientInfo = await req.body;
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



app.listen(port, () => {
  console.log("server is running");
});
