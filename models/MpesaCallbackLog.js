const mongoose = require('mongoose');
const { Schema, model } = mongoose;

/**
 * Raw record of every C2B confirmation Safaricom sends us, saved BEFORE any
 * processing. Safaricom sends each confirmation once, so if processing fails
 * this is the copy we recover from (see "recoverCallbacks" in
 * pages/api/unmatched-mpesa.js).
 *
 * status:
 *   processing - saved, processing started (stuck here = the function died mid-way)
 *   matched    - saved as ZakaPayment(s)
 *   unmatched  - saved to UnmatchedMpesaPayment for manual processing
 *   duplicate  - Safaricom re-sent a transaction we already have
 *   failed     - processing AND the unmatched fallback both failed; needs recovery
 */
const MpesaCallbackLogSchema = new Schema({
  transID: {
    type: String,
    trim: true
  },
  payload: {
    type: Schema.Types.Mixed,
    required: true
  },
  status: {
    type: String,
    enum: ['processing', 'matched', 'unmatched', 'duplicate', 'failed'],
    default: 'processing'
  },
  error: {
    type: String,
    trim: true
  },
  attempts: {
    type: Number,
    default: 1
  },
  lastAttemptAt: {
    type: Date,
    default: Date.now
  }
}, {
  timestamps: true
});

// One log per transaction (sparse: a payload without TransID is still stored)
MpesaCallbackLogSchema.index({ transID: 1 }, { unique: true, sparse: true });
MpesaCallbackLogSchema.index({ status: 1, updatedAt: 1 });

let MpesaCallbackLog;
try {
  MpesaCallbackLog = mongoose.model('MpesaCallbackLog');
} catch {
  MpesaCallbackLog = model('MpesaCallbackLog', MpesaCallbackLogSchema, 'mpesacallbacklogs');
}

module.exports = {
  MpesaCallbackLog,
  MpesaCallbackLogSchema
};
