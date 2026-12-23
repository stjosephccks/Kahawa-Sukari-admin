const axios = require('axios');
const { parseBillRef } = require('./utils/billRefParser');
const { looksLikeNotZaka } = require('./utils/notZakaRef');
const { parseMpesaTime, kenyaMonthYear } = require('./utils/mpesaDate');

class MpesaService {
  constructor() {
    this.environment = process.env.MPESA_ENVIRONMENT || 'sandbox';
    this.baseUrl = this.environment === 'production'
      ? 'https://api.safaricom.co.ke'
      : 'https://sandbox.safaricom.co.ke';

    // Parish credentials
    this.parish = {
      consumerKey: process.env.MPESA_PARISH_CONSUMER_KEY,
      consumerSecret: process.env.MPESA_PARISH_CONSUMER_SECRET,
      passkey: process.env.MPESA_PARISH_PASSKEY,
      paybill: process.env.MPESA_PARISH_PAYBILL
    };

    // Outstation credentials
    this.outstation = {
      consumerKey: process.env.MPESA_OUTSTATION_CONSUMER_KEY,
      consumerSecret: process.env.MPESA_OUTSTATION_CONSUMER_SECRET,
      passkey: process.env.MPESA_OUTSTATION_PASSKEY,
      paybill: process.env.MPESA_OUTSTATION_PAYBILL
    };

    // Token cache for each paybill
    this.tokens = {
      parish: { token: null, expiry: null },
      outstation: { token: null, expiry: null }
    };
  }

  /**
   * Get OAuth access token from Safaricom for specific paybill
   */
  async getAccessToken(paybillType = 'parish') {
    const credentials = paybillType === 'parish' ? this.parish : this.outstation;
    const tokenCache = this.tokens[paybillType];

    // Check if credentials are set
    if (!credentials.consumerKey || !credentials.consumerSecret) {
      throw new Error(`Missing credentials for ${paybillType}: consumerKey or consumerSecret not set`);
    }

    // Check if token is still valid
    if (tokenCache.token && tokenCache.expiry && Date.now() < tokenCache.expiry) {
      return tokenCache.token;
    }

    try {
      const auth = Buffer.from(`${credentials.consumerKey}:${credentials.consumerSecret}`).toString('base64');
      console.log(`Requesting token for ${paybillType} in ${this.environment} environment`);
      console.log(`URL: ${this.baseUrl}/oauth/v1/generate?grant_type=client_credentials`);
      
      const response = await axios.get(
        `${this.baseUrl}/oauth/v1/generate?grant_type=client_credentials`,
        {
          headers: {
            Authorization: `Basic ${auth}`
          }
        }
      );

      const token = response.data.access_token;
      const expiresIn = response.data.expires_in || 3600;

      // Cache token
      tokenCache.token = token;
      tokenCache.expiry = Date.now() + (expiresIn * 1000) - 60000; // Expire 1 minute early

      return token;
    } catch (error) {
      console.error(`Error getting access token for ${paybillType}:`, error.response?.data || error.message);
      console.error(`Environment: ${this.environment}`);
      console.error(`Consumer Key set: ${!!credentials.consumerKey}`);
      console.error(`Consumer Secret set: ${!!credentials.consumerSecret}`);
      throw new Error(`Failed to get access token: ${error.message}`);
    }
  }

  /**
   * Register C2B URLs for payment callbacks
   * Can register both parish and outstation paybills with their respective credentials
   */
  async registerC2BUrls(validationUrl, confirmationUrl) {
    const results = [];
    const paybills = [];

    // Add parish paybill
    if (this.parish.paybill) {
      paybills.push({ name: 'Parish', type: 'parish', shortcode: this.parish.paybill });
    }

    // Add outstation paybill if different
    if (this.outstation.paybill && this.outstation.paybill !== this.parish.paybill) {
      paybills.push({ name: 'Outstation', type: 'outstation', shortcode: this.outstation.paybill });
    }

    for (const paybill of paybills) {
      try {
        const token = await this.getAccessToken(paybill.type);
        const response = await axios.post(
          `${this.baseUrl}/mpesa/c2b/v2/registerurl`,
          {
            ShortCode: paybill.shortcode,
            ResponseType: 'Completed',
            ConfirmationURL: confirmationUrl,
            ValidationURL: validationUrl
          },
          {
            headers: {
              Authorization: `Bearer ${token}`,
              'Content-Type': 'application/json'
            }
          }
        );

        results.push({
          paybill: paybill.name,
          shortcode: paybill.shortcode,
          success: true,
          data: response.data
        });
      } catch (error) {
        console.error(`Error registering C2B URLs for ${paybill.name}:`, error);
        results.push({
          paybill: paybill.name,
          shortcode: paybill.shortcode,
          success: false,
          error: error.message
        });
      }
    }

    return results;
  }

  /**
   * Validate C2B payment (called by Safaricom before payment is processed)
   */
  validateC2BPayment(paymentData) {
    // Always return success to accept all payments
    // Validation logic can be added here if needed
    return {
      ResponseCode: '00000000',
      ResponseDesc: 'Success'
    };
  }

  /**
   * Helper to generate zakaNumber variants (e.g. "0435" -> ["0435", "435"])
   */
  getZakaVariants(zakaNum) {
    if (!zakaNum) return [];
    const str = String(zakaNum).trim();
    const unpadded = str.replace(/^0+/, '');
    const variants = new Set([
      str,
      unpadded,
      unpadded ? unpadded.padStart(3, '0') : '0',
      unpadded ? unpadded.padStart(4, '0') : '00'
    ]);
    return Array.from(variants).filter(Boolean);
  }

  /**
   * Escape a value so it is matched literally inside a regex
   */
  escapeRegex(str) {
    return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }

  /**
   * Has this M-Pesa transaction already been recorded anywhere?
   * Multi-month payments are stored with receipts like "TRANSID-Nov", so we
   * match the bare TransID and the TransID- prefix. Archived unmatched
   * records count as existing too.
   * @returns {'matched'|'unmatched'|null}
   */
  async findExistingTransaction(transID) {
    if (!transID) return null;
    const ZakaPayment = require('../models/ZakaPayment').ZakaPayment;
    const UnmatchedMpesaPayment = require('../models/UnmatchedMpesaPayment').UnmatchedMpesaPayment;

    const inZaka = await ZakaPayment.exists({
      $or: [
        { mpesaReceipt: transID },
        { mpesaReceipt: { $regex: `^${this.escapeRegex(transID)}-` } }
      ]
    });
    if (inZaka) return 'matched';

    const inUnmatched = await UnmatchedMpesaPayment.exists({ transID });
    if (inUnmatched) return 'unmatched';

    return null;
  }

  /**
   * Step 1 of every confirmation: store the raw payload before doing anything
   * else, so a failure later on can always be recovered.
   * @returns {{ skip: boolean }} skip=true when another request is already
   *   processing this same transaction right now
   */
  async recordCallback(paymentData) {
    const MpesaCallbackLog = require('../models/MpesaCallbackLog').MpesaCallbackLog;
    const transID = paymentData?.TransID ? String(paymentData.TransID).trim() : undefined;

    try {
      await MpesaCallbackLog.create({ transID, payload: paymentData, status: 'processing' });
      return { skip: false };
    } catch (error) {
      if (error.code !== 11000) throw error;
    }

    // Safaricom sent this TransID before. If another request is processing it
    // at this very moment, let that one finish instead of racing it.
    const existing = await MpesaCallbackLog.findOne({ transID });
    const busy = existing?.status === 'processing' &&
      existing.lastAttemptAt && (Date.now() - existing.lastAttemptAt.getTime()) < 60 * 1000;
    if (busy) return { skip: true };

    await MpesaCallbackLog.updateOne(
      { transID },
      { $set: { status: 'processing', lastAttemptAt: new Date() }, $inc: { attempts: 1 } }
    );
    return { skip: false };
  }

  async updateCallbackLog(transID, status, error) {
    if (!transID) return;
    try {
      const MpesaCallbackLog = require('../models/MpesaCallbackLog').MpesaCallbackLog;
      await MpesaCallbackLog.updateOne(
        { transID: String(transID).trim() },
        { $set: { status, error: error || null } }
      );
    } catch (logError) {
      console.error(`[MPESA] Could not update callback log for TransID=${transID}:`, logError.message);
    }
  }

  /**
   * Save a transaction to the Unmatched M-Pesa list so an admin can process it
   * by hand. Used for genuinely unmatched payments and as the fallback when
   * automatic processing fails. A duplicate TransID is not an error.
   */
  async saveUnmatched(paymentData, reason, extra = {}) {
    const UnmatchedMpesaPayment = require('../models/UnmatchedMpesaPayment').UnmatchedMpesaPayment;
    const { TransID, TransAmount, BillRefNumber, MSISDN, TransTime, BusinessShortCode } = paymentData;

    let hints = {};
    try {
      if (BillRefNumber && String(BillRefNumber).trim()) {
        const parsed = parseBillRef(String(BillRefNumber));
        hints = {
          parsedZakaNumber: parsed.zakaNumber || null,
          parsedMonth: parsed.month || null,
          parsedMonths: parsed.months || [],
          parsedYear: parsed.year || null,
          parseConfidence: parsed.confidence || 'none'
        };
      }
    } catch (parseError) {
      console.error('[MPESA] BillRef parse failed while saving unmatched:', parseError.message);
    }

    const paybillSource = BusinessShortCode === this.parish.paybill ? 'Parish' :
                         BusinessShortCode === this.outstation.paybill ? 'Outstation' : 'Unknown';

    try {
      await UnmatchedMpesaPayment.create({
        transID: TransID,
        transAmount: parseFloat(TransAmount),
        billRefNumber: BillRefNumber,
        msisdn: this.normalizePhoneNumber(MSISDN ? String(MSISDN) : ''),
        transTime: TransTime,
        businessShortCode: BusinessShortCode,
        paybillSource,
        matchedBy: 'none',
        reason,
        ...hints,
        ...extra
      });
    } catch (error) {
      if (error.code === 11000) return; // already in the list
      throw error;
    }
  }

  /**
   * Called by Safaricom after a payment succeeds (both paybills).
   * Save first, then process; on any processing error the payment goes to the
   * Unmatched M-Pesa list instead of being dropped.
   */
  async processC2BConfirmation(paymentData) {
    const transID = paymentData?.TransID;

    // 1. Save the raw payload first
    try {
      const { skip } = await this.recordCallback(paymentData);
      if (skip) {
        console.log(`[MPESA] TransID=${transID} is already being processed by another request. Skipping.`);
        return { ResultCode: 0, ResultDesc: 'Payment already being processed' };
      }
    } catch (logError) {
      // Could not even store the payload (e.g. database down). Print it so it
      // can be recovered from the Vercel logs, then still try to process.
      console.error('[MPESA] Could not store callback payload:', logError.message,
        JSON.stringify({ TransID: paymentData?.TransID, TransAmount: paymentData?.TransAmount, BillRefNumber: paymentData?.BillRefNumber, TransTime: paymentData?.TransTime, BusinessShortCode: paymentData?.BusinessShortCode }));
    }

    // 2. Process
    try {
      const result = await this._processC2B(paymentData);
      await this.updateCallbackLog(transID, result.outcome);
      return { ResultCode: result.ResultCode, ResultDesc: result.ResultDesc };
    } catch (error) {
      console.error(`[MPESA] Error processing C2B confirmation for TransID=${transID}:`, error);
      return this.handleProcessingFailure(paymentData, error);
    }
  }

  /**
   * Automatic processing threw. Make sure the payment is not lost: if nothing
   * was saved for it, put it in the Unmatched M-Pesa list.
   */
  async handleProcessingFailure(paymentData, error) {
    const transID = paymentData?.TransID;
    try {
      const existing = await this.findExistingTransaction(transID);
      if (existing === 'matched') {
        // Some ZakaPayment(s) exist even though processing failed (rollback failed)
        await this.updateCallbackLog(transID, 'failed', `Partially saved, check zaka payments: ${error.message}`);
        return { ResultCode: 0, ResultDesc: 'Payment received' };
      }
      if (existing !== 'unmatched') {
        await this.saveUnmatched(paymentData, `Automatic processing failed: ${error.message}`.slice(0, 500));
      }
      await this.updateCallbackLog(transID, 'unmatched', error.message);
      console.log(`[MPESA] TransID=${transID} moved to Unmatched M-Pesa after processing error.`);
      return { ResultCode: 0, ResultDesc: 'Payment received for manual processing' };
    } catch (fallbackError) {
      console.error(`[MPESA] Fallback to unmatched FAILED for TransID=${transID}:`, fallbackError);
      await this.updateCallbackLog(transID, 'failed', `${error.message} | fallback: ${fallbackError.message}`);
      return { ResultCode: 1, ResultDesc: 'Error processing payment' };
    }
  }

  /**
   * Admin recovery: callbacks stuck in "processing" (function died mid-way) or
   * "failed" are checked again. If the transaction is not recorded anywhere it
   * is added to the Unmatched M-Pesa list. Never creates duplicates.
   */
  async recoverStuckCallbacks() {
    const MpesaCallbackLog = require('../models/MpesaCallbackLog').MpesaCallbackLog;
    const logs = await MpesaCallbackLog.find(this.stuckCallbackQuery()).limit(200);
    const summary = { checked: logs.length, alreadyRecorded: 0, movedToUnmatched: 0, errors: 0 };

    for (const log of logs) {
      try {
        const existing = await this.findExistingTransaction(log.transID);
        if (existing && !(log.status === 'failed' && (log.error || '').startsWith('Partially saved'))) {
          await MpesaCallbackLog.updateOne({ _id: log._id }, { $set: { status: existing } });
          summary.alreadyRecorded++;
          continue;
        }
        if (existing === 'matched') {
          // Partial save: leave it flagged for a human to check
          summary.errors++;
          continue;
        }
        await this.saveUnmatched(log.payload || {},
          `Recovered: automatic processing did not finish${log.error ? ` (${log.error})` : ''}`.slice(0, 500));
        await MpesaCallbackLog.updateOne({ _id: log._id }, { $set: { status: 'unmatched' } });
        summary.movedToUnmatched++;
      } catch (error) {
        console.error(`[MPESA] Recovery failed for TransID=${log.transID}:`, error);
        summary.errors++;
      }
    }
    return summary;
  }

  /** Callbacks that need attention: failed, or stuck processing for 5+ minutes */
  stuckCallbackQuery() {
    return {
      $or: [
        { status: 'failed' },
        { status: 'processing', lastAttemptAt: { $lt: new Date(Date.now() - 5 * 60 * 1000) } }
      ]
    };
  }

  /**
   * The actual matching logic. Throws on unexpected errors (handled by
   * processC2BConfirmation). Returns { ResultCode, ResultDesc, outcome }.
   */
  async _processC2B(paymentData) {
    try {
      const {
        TransID,
        TransAmount,
        BillRefNumber,
        MSISDN,
        TransTime,
        BusinessShortCode
      } = paymentData;

      // Duplicate callback guard: already saved as zaka payment(s) (incl.
      // multi-month "TRANSID-Nov" receipts) or already in the unmatched list
      const ZakaPayment = require('../models/ZakaPayment').ZakaPayment;
      if (TransID) {
        const existing = await this.findExistingTransaction(TransID);
        if (existing) {
          console.log(`Duplicate C2B callback received for TransID=${TransID}. Already recorded (${existing}).`);
          return {
            ResultCode: 0,
            ResultDesc: 'Payment already processed',
            outcome: 'duplicate'
          };
        }
      }

      // Determine which paybill received the payment
      const paybillSource = BusinessShortCode === this.parish.paybill ? 'Parish' :
                           BusinessShortCode === this.outstation.paybill ? 'Outstation' : 'Unknown';

      // Normalize phone number
      const phoneNumber = this.normalizePhoneNumber(MSISDN);

      // Validate phone number - if it's corrupted (too long), log it
      if (phoneNumber.length > 15) {
        console.error(`Corrupted phone number detected: Raw MSISDN=${MSISDN}, Normalized=${phoneNumber}`);
      }

      // Try to match by zaka number first
      let zakaMember = null;
      let matchedBy = null;

      // Parse BillRefNumber for zaka number and month(s)
      let parsedZakaNumber = null;
      let parsedMonth = null;
      let parsedMonths = [];
      let parsedYear = null;
      let parseConfidence = 'none';
      let parsed = null;

      if (BillRefNumber && BillRefNumber.trim()) {
        parsed = parseBillRef(BillRefNumber);
        parsedZakaNumber = parsed.zakaNumber;
        parsedMonth = parsed.month;
        parsedMonths = parsed.months || [];
        parsedYear = parsed.year;
        parseConfidence = parsed.confidence;
        console.log(`[BillRefParser] Raw="${BillRefNumber}" → zakaNumber=${parsedZakaNumber}, months=${JSON.stringify(parsedMonths)}, year=${parsedYear}, confidence=${parseConfidence}`);
      }

      // Sadaka / offering / thanksgiving / designated: never record as zaka and never text.
      // Goes to Unmatched so the office can handle it.
      if (looksLikeNotZaka(BillRefNumber)) {
        console.log(`[MPESA] Reference "${BillRefNumber}" looks like another collection, not zaka: TransID=${TransID}`);
        await this.saveUnmatched(paymentData, 'Reference looks like sadaka / another collection, not zaka');
        return {
          ResultCode: 0,
          ResultDesc: 'Payment received for manual processing',
          outcome: 'unmatched'
        };
      }

      const Zaka = require('../models/Zaka').Zaka;

      // Try to match by zaka number from parsed BillRefNumber (using variants for zero-padding mismatch)
      if (parsedZakaNumber) {
        const zakaVariants = this.getZakaVariants(parsedZakaNumber);
        zakaMember = await Zaka.findOne({ zakaNumber: { $in: zakaVariants } });
        if (zakaMember) matchedBy = 'zakaNumber';
      }

      // If not matched by zaka number, try by phone number (only if phone number is valid)
      if (!zakaMember && phoneNumber.length <= 15) {
        const Zaka = require('../models/Zaka').Zaka;
        zakaMember = await Zaka.findOne({
          $or: [
            { mobileNumber: phoneNumber },
            { mobileNumber2: phoneNumber }
          ]
        });
        if (zakaMember) {
          matchedBy = 'phoneNumber';
        }
      }

      if (!zakaMember) {
        console.log(`No zaka member found for payment: TransID=${TransID}, Phone=${phoneNumber}, Ref=${BillRefNumber}, Paybill=${paybillSource}`);

        // Log unmatched payment for manual processing (parsed hints pre-fill the admin form).
        // Errors are NOT swallowed: they fall through to handleProcessingFailure.
        await this.saveUnmatched(paymentData, 'No zaka member found with zaka number or phone number');

        return {
          ResultCode: 0,
          ResultDesc: 'Payment received for manual processing',
          outcome: 'unmatched'
        };
      }

      // Determine months and year:
      // 1. Use parsed months from BillRefNumber if available
      // 2. Otherwise the month the member PAID in (Kenya time), not the server's
      //    clock: the server is on UTC, and recovered callbacks run days later
      const transactionDate = this.parseMpesaDate(TransTime);
      const paidIn = kenyaMonthYear(transactionDate);
      const activeMonths = (parsedMonths && parsedMonths.length > 0)
        ? parsedMonths
        : [parsedMonth || paidIn.month];
      const paymentYear  = parsedYear  || paidIn.year;
      const monthSource  = (parsedMonths && parsedMonths.length > 0) ? `BillRef (${parseConfidence})` : 'month paid in (no month in reference)';

      const totalAmount = parseFloat(TransAmount);
      const amountPerMonth = Math.round((totalAmount / activeMonths.length) * 100) / 100;

      // Helper to format months array for SMS (e.g. ["August", "September"] -> "August & September")
      const formatMonthsForSms = (monthsArr) => {
        if (monthsArr.length === 1) return monthsArr[0];
        if (monthsArr.length === 2) return `${monthsArr[0]} & ${monthsArr[1]}`;
        return `${monthsArr.slice(0, -1).join(', ')} & ${monthsArr[monthsArr.length - 1]}`;
      };

      const consolidatedMonthsStr = formatMonthsForSms(activeMonths);
      const createdPayments = [];

      try {
      for (let idx = 0; idx < activeMonths.length; idx++) {
        const m = activeMonths[idx];
        const receiptForDoc = activeMonths.length > 1
          ? `${TransID}-${m.substring(0, 3)}`
          : TransID;

        const paymentDoc = await ZakaPayment.create({
          zakaNumber: zakaMember.zakaNumber,
          zakaMember: zakaMember._id,
          month: m,
          year: paymentYear,
          amount: amountPerMonth,
          paymentMethod: 'mpesa',
          paymentDate: transactionDate,
          mpesaReceipt: receiptForDoc,
          mpesaPhoneNumber: phoneNumber,
          mpesaTransactionDate: transactionDate,
          mpesaPaybillNumber: BusinessShortCode,
          recordedBy: 'M-Pesa System',
          notes: `Matched by ${matchedBy} | Month: ${m} ${paymentYear} (${idx + 1}/${activeMonths.length} from ${monthSource}) | Paybill: ${paybillSource}`
        });

        createdPayments.push(paymentDoc);
      }
      } catch (createError) {
        // Undo a partial multi-month save so the whole payment can go to the
        // unmatched list cleanly (no half-recorded transactions)
        if (createdPayments.length > 0) {
          try {
            await ZakaPayment.deleteMany({ _id: { $in: createdPayments.map(p => p._id) } });
          } catch (rollbackError) {
            console.error(`[MPESA] Rollback failed for TransID=${TransID}:`, rollbackError);
          }
        }
        throw createError;
      }

      // Send ONE single consolidated SMS confirmation. The payment is already
      // saved, so an SMS problem must never fail (or re-route) the payment.
      try {
        const primaryPayment = createdPayments[0];
        await this.sendPaymentConfirmation(zakaMember, primaryPayment, consolidatedMonthsStr, paymentYear, phoneNumber);
      } catch (smsError) {
        console.error(`[SMS] Confirmation SMS failed for TransID=${TransID}:`, smsError);
      }

      return {
        ResultCode: 0,
        ResultDesc: 'Payment processed successfully',
        outcome: 'matched'
      };
    } catch (error) {
      throw error; // handled by processC2BConfirmation -> handleProcessingFailure
    }
  }

  /**
   * Normalize phone number to standard format
   */
  normalizePhoneNumber(phone) {
    if (!phone) return '';
    let cleaned = phone.replace(/\D/g, '');
    if (cleaned.startsWith('0')) {
      cleaned = '254' + cleaned.substring(1);
    } else if (cleaned.startsWith('7')) {
      cleaned = '254' + cleaned;
    } else if (cleaned.startsWith('1')) {
      cleaned = '254' + cleaned;
    }
    return cleaned;
  }

  /**
   * Parse M-Pesa date format (YYYYMMDDHHmmss)
   */
  // TransTime is Kenya time (UTC+3). Without the offset a UTC server stored
  // every payment 3 hours late. Unreadable times fall back to "now".
  parseMpesaDate(mpesaDate) {
    return parseMpesaTime(mpesaDate) || new Date();
  }

  /**
   * Send SMS confirmation for successful payment.
   * @param {Object} zakaMember     - The matched Zaka document
   * @param {Object} payment        - The created ZakaPayment document
   * @param {string} month          - Payment month (e.g. 'September')
   * @param {number} year           - Payment year (e.g. 2024)
   * @param {string} mpesaPhone     - The phone number that actually sent the M-Pesa (guaranteed active)
   */
  async sendPaymentConfirmation(zakaMember, payment, month, year, mpesaPhone) {
    const SmsLog = require('../models/SmsLog').SmsLog;
    const ZakaPayment = require('../models/ZakaPayment').ZakaPayment;

    // Prevent sending duplicate SMS if an SMS was already successfully sent for this payment
    if (payment?._id) {
      const existingSentSms = await SmsLog.findOne({ paymentId: payment._id, status: 'sent' });
      if (existingSentSms) {
        console.log(`[SMS] SMS already sent for paymentId=${payment._id}. Skipping duplicate SMS.`);
        return;
      }
    }

    // Pick the best SMS target:
    // 1. The M-Pesa sender's number (we KNOW it's live, provided it's not a masked hash > 15 chars)
    // 2. Fall back to mobileNumber on the member record
    // 3. Last resort: mobileNumber2
    const isValidMpesaPhone = mpesaPhone && mpesaPhone.length <= 15;
    const smsTarget =
      (isValidMpesaPhone ? mpesaPhone : null) ||
      zakaMember.mobileNumber ||
      zakaMember.mobileNumber2;

    if (!smsTarget) {
      console.warn(`[SMS] No phone number available for zakaNumber=${zakaMember.zakaNumber}. Skipping SMS.`);
      await ZakaPayment.findByIdAndUpdate(payment._id, {
        smsSent: false,
        smsStatus: 'failed',
        smsError: 'No phone number available for member'
      });
      return;
    }

    try {
      const smsService = require('./smsService').default;

      // Get M-Pesa confirmation template
      const SmsTemplate = require('../models/SmsTemplate').SmsTemplate;
      const template = await SmsTemplate.findOne({
        type: 'mpesa_confirmation',
        isActive: true
      });

      let message;
      if (template) {
        // Replace variables in template
        const variables = {
          fullName: zakaMember.fullName,
          zakaNumber: zakaMember.zakaNumber,
          month: month,
          year: year,
          amount: payment.amount,
          receipt: payment.mpesaReceipt,
          paybill: payment.mpesaPaybillNumber
        };
        message = this.replaceTemplateVariables(template.template, variables);
      } else {
        // Default message if no template found
        message = `Thank you ${zakaMember.fullName}! We have received your zaka payment for ${month} ${year}. Your zaka number is ${zakaMember.zakaNumber}. Payment confirmed via M-Pesa. God bless you!`;
      }

      // Log SMS attempt
      const smsLog = await SmsLog.create({
        recipient: smsTarget,
        recipientName: zakaMember.fullName,
        zakaNumber: zakaMember.zakaNumber,
        message: message,
        templateType: 'mpesa_confirmation',
        status: 'pending',
        paymentId: payment._id
      });

      // Send SMS — note: smsService exposes sendSingleSMS (not sendSMS)
      const result = await smsService.sendSingleSMS(smsTarget, message);

      // Update SMS log
      smsLog.status = result.success ? 'sent' : 'failed';
      smsLog.apiResponse = result.data;
      smsLog.error = result.error || null;
      smsLog.sentAt = new Date();
      await smsLog.save();

      // Update payment record
      await ZakaPayment.findByIdAndUpdate(payment._id, {
        smsSent: result.success,
        smsSentAt: new Date(),
        smsStatus: result.success ? 'sent' : 'failed',
        smsError: result.error || null
      });

    } catch (error) {
      console.error('Error sending SMS confirmation:', error);

      // Log failed SMS attempt
      try {
        await SmsLog.create({
          recipient: smsTarget || zakaMember.mobileNumber || 'unknown',
          recipientName: zakaMember.fullName,
          zakaNumber: zakaMember.zakaNumber,
          message: 'Failed to generate/send SMS',
          templateType: 'mpesa_confirmation',
          status: 'failed',
          paymentId: payment._id,
          error: error.message
        });

        // Update payment record with failure
        await ZakaPayment.findByIdAndUpdate(payment._id, {
          smsSent: false,
          smsStatus: 'failed',
          smsError: error.message
        });
      } catch (logError) {
        console.error('Error logging SMS failure:', logError);
      }
    }
  }

  /**
   * Replace variables in template with actual values
   */
  replaceTemplateVariables(template, variables) {
    let message = template;
    for (const [key, value] of Object.entries(variables)) {
      message = message.replace(new RegExp(`{${key}}`, 'g'), value);
    }
    return message;
  }
}

module.exports = new MpesaService();
