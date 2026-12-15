import { Schema, model } from "mongoose";

const conversationSchema = new Schema({
  type: { type: String, enum: ["dm", "group"], required: true, index: true },
  name: { type: String, default: "" },
  description: { type: String, default: "" },
  avatarUrl: { type: String, default: "" },
  createdBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
  admins: [{ type: Schema.Types.ObjectId, ref: "User" }],
  lastMessageAt: { type: Date, default: null, index: true },
  deletedAt: { type: Date, default: null },
  createdAt: { type: Date, default: Date.now },
});
export const Conversation = model("Conversation", conversationSchema);

const conversationMemberSchema = new Schema({
  conversation: { type: Schema.Types.ObjectId, ref: "Conversation", required: true, index: true },
  user: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
  lastReadAt: { type: Date, default: null },
  muted: { type: Boolean, default: false },
  joinedAt: { type: Date, default: Date.now },
});
conversationMemberSchema.index({ conversation: 1, user: 1 }, { unique: true });
export const ConversationMember = model("ConversationMember", conversationMemberSchema);

const channelSchema = new Schema({
  name: { type: String, required: true, trim: true, maxlength: 100 },
  slug: { type: String, unique: true, sparse: true },
  description: { type: String, default: "" },
  type: { type: String, enum: ["public", "private", "department", "project", "announcement", "general"], default: "public", index: true },
  department: { type: Schema.Types.ObjectId, ref: "Department", default: null, index: true },
  project: { type: Schema.Types.ObjectId, ref: "Project", default: null },
  createdBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
  moderators: [{ type: Schema.Types.ObjectId, ref: "User" }],
  archivedAt: { type: Date, default: null },
  createdAt: { type: Date, default: Date.now },
});
export const Channel = model("Channel", channelSchema);

const channelMemberSchema = new Schema({
  channel: { type: Schema.Types.ObjectId, ref: "Channel", required: true, index: true },
  user: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
  role: { type: String, enum: ["moderator", "member"], default: "member" },
  lastReadAt: { type: Date, default: null },
  joinedAt: { type: Date, default: Date.now },
});
channelMemberSchema.index({ channel: 1, user: 1 }, { unique: true });
export const ChannelMember = model("ChannelMember", channelMemberSchema);

const deliveryReceipt = new Schema({
  user: { type: Schema.Types.ObjectId, ref: "User", required: true },
  at: { type: Date, default: Date.now },
}, { _id: false });

const reaction = new Schema({
  user: { type: Schema.Types.ObjectId, ref: "User", required: true },
  emoji: { type: String, required: true, maxlength: 16 },
}, { _id: true });

const messageSchema = new Schema({
  conversation: { type: Schema.Types.ObjectId, ref: "Conversation", default: null, index: true },
  channel: { type: Schema.Types.ObjectId, ref: "Channel", default: null, index: true },
  sender: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
  body: { type: String, default: "", maxlength: 10000 },
  attachments: [{ type: Schema.Types.ObjectId, ref: "FileRecord" }],
  replyTo: { type: Schema.Types.ObjectId, ref: "Message", default: null },
  clientId: { type: String, default: null },
  mentions: [{ type: Schema.Types.ObjectId, ref: "User" }],
  deliveredTo: { type: [deliveryReceipt], default: [] },
  reactions: { type: [reaction], default: [] },
  pinned: { type: Boolean, default: false },
  editedAt: Date,
  deletedAt: { type: Date, default: null },
  createdAt: { type: Date, default: Date.now, index: true },
});
messageSchema.index({ conversation: 1, createdAt: -1 });
messageSchema.index({ channel: 1, createdAt: -1 });
messageSchema.index({ sender: 1, clientId: 1 }, { unique: true, sparse: true, partialFilterExpression: { clientId: { $type: "string" } } });
messageSchema.index({ body: "text" });
export const Message = model("Message", messageSchema);
