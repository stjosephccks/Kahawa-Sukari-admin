// Browser helper: send a payment; if the server says the month is already paid,
// ask the admin and only re-send (with confirmPaidMonths) if they really mean it.
import axios from "axios";

export class CancelledByUser extends Error {}

export async function sendWithPaidMonthCheck(method, url, body) {
  try {
    return await axios({ method, url, data: body });
  } catch (err) {
    if (err.response?.status === 409 && err.response?.data?.code === 'MONTH_ALREADY_PAID') {
      const ok = window.confirm(`${err.response.data.error}\n\nRecord it for this month anyway?`);
      if (!ok) throw new CancelledByUser('Not recorded - please check the month.');
      return axios({ method, url, data: { ...body, confirmPaidMonths: true } });
    }
    throw err;
  }
}
