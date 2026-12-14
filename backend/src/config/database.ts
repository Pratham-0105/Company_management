import mongoose from "mongoose";
import { env } from "./env.js";

export async function connectDb(uri = env.mongoUri): Promise<typeof mongoose> {
  mongoose.set("strictQuery", true);
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 10000 });
  console.log(`[db] connected: ${mongoose.connection.name} @ ${mongoose.connection.host}`);
  return mongoose;
}
export async function disconnectDb() {
  await mongoose.disconnect();
}
