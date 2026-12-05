const mongoose = require('mongoose');
const { Schema, model } = mongoose;

/**
 * A tick in the hard-copy zaka register for a zaka number that has no member
 * in the system yet. It is highlighted on the Zaka Register page until:
 *   added     - the member was registered and the tick was added as a 'register' payment
 *   dismissed - checked and not a real payment (e.g. a typo in the book), with a note
 */
const RegisterPendingTickSchema = new Schema({
  zakaNumber: { type: String, required: true, trim: true }, // as printed in the book, e.g. "0077"
  year: { type: Number, required: true },
  month: {
    type: String,
    required: true,
    enum: ['January', 'February', 'March', 'April', 'May', 'June',
      'July', 'August', 'September', 'October', 'November', 'December']
  },
  book: Number,
  page: Number,
  status: { type: String, enum: ['pending', 'added', 'dismissed'], default: 'pending' },
  note: { type: String, trim: true },
  payment: { type: Schema.Types.ObjectId, ref: 'ZakaPayment' },
  resolvedBy: { type: String, trim: true },
  resolvedAt: Date
}, { timestamps: true });

RegisterPendingTickSchema.index({ zakaNumber: 1, year: 1, month: 1 }, { unique: true });
RegisterPendingTickSchema.index({ status: 1 });

let RegisterPendingTick;
try {
  RegisterPendingTick = mongoose.model('RegisterPendingTick');
} catch {
  RegisterPendingTick = model('RegisterPendingTick', RegisterPendingTickSchema, 'registerpendingticks');
}

module.exports = { RegisterPendingTick, RegisterPendingTickSchema };
