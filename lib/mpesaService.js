const axios = require('axios');
const { parseBillRef } = require('./utils/billRefParser');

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
   * Process C2B payment confirmation (called by Safaricom after payment is successful)
   * Handles payments from both parish and outstation paybills
   */
  async processC2BConfirmation(paymentData) {
    try {
      const {
        TransID,
        TransAmount,
        BillRefNumber,
        MSISDN,
        TransTime,
        BusinessShortCode
      } = paymentData;

      // Duplicate callback guard: check if transaction was already processed
      const ZakaPayment = require('../models/ZakaPayment').ZakaPayment;
      if (TransID) {
        const existingPayment = await ZakaPayment.findOne({ mpesaReceipt: TransID });
        if (existingPayment) {
          console.log(`Duplicate C2B callback received for TransID=${TransID}. Payment already processed.`);
          return {
            ResultCode: 0,
            ResultDesc: 'Payment already processed'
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

        // Log unmatched payment for manual processing (include parsed hints for admin UI)
        const UnmatchedMpesaPayment = require('../models/UnmatchedMpesaPayment').UnmatchedMpesaPayment;
        try {
          await UnmatchedMpesaPayment.create({
            transID: TransID,
            transAmount: parseFloat(TransAmount),
            billRefNumber: BillRefNumber,
            msisdn: phoneNumber,
            transTime: TransTime,
            businessShortCode: BusinessShortCode,
            paybillSource: paybillSource,
            matchedBy: 'none',
            reason: 'No zaka member found with zaka number or phone number',
            // Parser hints to help admin pre-fill the manual assignment form
            parsedZakaNumber: parsedZakaNumber || null,
            parsedMonth: parsedMonth || null,
            parsedMonths: parsedMonths,
            parsedYear: parsedYear || null,
            parseConfidence: parseConfidence,
          });
        } catch (logError) {
          console.error('Error logging unmatched payment:', logError);
        }

        return {
          ResultCode: 1,
          ResultDesc: 'No matching zaka member found'
        };
      }

      // Determine months and year:
      // 1. Use parsed months from BillRefNumber if available
      // 2. Otherwise fall back to current calendar month
      const transactionDate = this.parseMpesaDate(TransTime);
      const activeMonths = (parsedMonths && parsedMonths.length > 0)
        ? parsedMonths
        : [parsedMonth || new Date().toLocaleString('default', { month: 'long' })];
      const paymentYear  = parsedYear  || new Date().getFullYear();
      const monthSource  = (parsedMonths && parsedMonths.length > 0) ? `BillRef (${parseConfidence})` : 'current month (fallback)';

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

      // Send ONE single consolidated SMS confirmation
      const primaryPayment = createdPayments[0];
      await this.sendPaymentConfirmation(zakaMember, primaryPayment, consolidatedMonthsStr, paymentYear, phoneNumber);

      return {
        ResultCode: 0,
        ResultDesc: 'Payment processed successfully'
      };
    } catch (error) {
      console.error('Error processing C2B confirmation:', error);
      return {
        ResultCode: 1,
        ResultDesc: 'Error processing payment'
      };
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
  parseMpesaDate(mpesaDate) {
    const year = mpesaDate.substring(0, 4);
    const month = mpesaDate.substring(4, 6);
    const day = mpesaDate.substring(6, 8);
    const hour = mpesaDate.substring(8, 10);
    const minute = mpesaDate.substring(10, 12);
    const second = mpesaDate.substring(12, 14);
    return new Date(`${year}-${month}-${day}T${hour}:${minute}:${second}`);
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
