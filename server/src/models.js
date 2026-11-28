const mongoose = require('mongoose');
const { Schema } = mongoose;

const User = mongoose.model('User', new Schema({
  name: { type: String, required: true, trim: true, maxlength: 30 },
  email: { type: String, required: true, unique: true, lowercase: true },
  passwordHash: { type: String, required: true },
  role: { type: String, enum: ['user', 'admin'], default: 'user' },
  color: { type: String, default: '#4f46e5' },
}, { timestamps: true }));

const Room = mongoose.model('Room', new Schema({
  name: { type: String, required: true, unique: true, lowercase: true, trim: true, maxlength: 24 },
  description: { type: String, default: '', maxlength: 120 },
  createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
}, { timestamps: true }));

const Message = mongoose.model('Message', new Schema({
  room: { type: Schema.Types.ObjectId, ref: 'Room', index: true, required: true },
  user: { type: Schema.Types.ObjectId, ref: 'User' },
  userName: String,
  color: String,
  text: { type: String, required: true, maxlength: 1000 },
}, { timestamps: { createdAt: true, updatedAt: false } }));

module.exports = { User, Room, Message };
