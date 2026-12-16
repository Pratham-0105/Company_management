import { Schema, model } from "mongoose";

export const MEETING_TYPES = ["zoom", "google-meet"] as const;
export const MEETING_STATUSES = ["scheduled", "cancelled", "completed"] as const;
export const RSVP_STATUSES = ["invited", "accepted", "declined", "tentative"] as const;

const participant = new Schema({
  user: { type: Schema.Types.ObjectId, ref: "User", required: true },
  responseStatus: { type: String, enum: RSVP_STATUSES, default: "invited" },
  respondedAt: { type: Date, default: null },
}, { _id: true });

const meetingSchema = new Schema({
  title: { type: String, required: true, trim: true, maxlength: 300 },
  description: { type: String, default: "", maxlength: 5000 },
  organizer: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
  participants: { type: [participant], default: [] },
  startAt: { type: Date, required: true, index: true },
  endAt: { type: Date, required: true, index: true },
  timezone: { type: String, default: "Asia/Kolkata" },
  meetingType: { type: String, enum: MEETING_TYPES, required: true },
  meetingLink: { type: String, default: "" },
  providerMeetingId: { type: String, default: "" },
  linkIsPlaceholder: { type: Boolean, default: false },
  location: { type: String, default: "", maxlength: 300 },
  project: { type: Schema.Types.ObjectId, ref: "Project", default: null, index: true },
  status: { type: String, enum: MEETING_STATUSES, default: "scheduled", index: true },
  reminderSentAt: { type: Date, default: null },
  createdAt: { type: Date, default: Date.now, index: true },
  updatedAt: { type: Date, default: Date.now },
});
meetingSchema.index({ startAt: 1, status: 1 });
meetingSchema.index({ organizer: 1, startAt: -1 });
meetingSchema.index({ "participants.user": 1, startAt: 1 });
export const Meeting = model("Meeting", meetingSchema);
