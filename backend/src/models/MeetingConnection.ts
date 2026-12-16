import { Schema, model } from "mongoose";

/** Per-user OAuth connection for creating meeting links on the organizer's own
 *  Google / Zoom account. Tokens are stored AES-256-GCM encrypted. */
const connectionSchema = new Schema({
  user: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
  provider: { type: String, enum: ["google", "zoom"], required: true },
  email: { type: String, default: "" },
  accessTokenEnc: { type: String, default: "" },
  refreshTokenEnc: { type: String, default: "" },
  expiresAt: { type: Date, default: null },
  scopes: { type: String, default: "" },
  createdAt: { type: Date, default: Date.now },
  updatedAt: { type: Date, default: Date.now },
});
connectionSchema.index({ user: 1, provider: 1 }, { unique: true });
export const MeetingConnection = model("MeetingConnection", connectionSchema);
