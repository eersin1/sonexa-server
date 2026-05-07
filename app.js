import dotenv from "dotenv";
dotenv.config();

import path from "path";
import util from 'node:util';
import fs from "fs/promises";
import express from "express";
import helmet from "helmet";
import { rateLimit } from "express-rate-limit";
import { setTimeout as delay } from 'timers/promises';
import pino from 'pino';

const logger = pino();

const {
  CLINIC_NAME,
  SERVER_IP,
  SIP_URL,
  SIP_TOKEN,
  CALLER_ID,
  AGENT_ID,
  EMAIL_WEBHOOK,
  EMAIL_RECIPIENT,
  EMAIL_SUBJECT
} = process.env;

const debug = process.env.DEBUG === 'true';
const SERVER_PORT = Number(process.env.SERVER_PORT);
const MOUNT_DIR = process.env.MOUNT_DIR || "/data";
const PHASE_DELAY_MS = Number(process.env.PHASE_DELAY_MS);
const TRANSFER_WAIT_MS = Number(process.env.TRANSFER_WAIT_MS);
const CALL_START_TIMEOUT_MS = Number(process.env.CALL_START_TIMEOUT_MS);
const CALL_FINISH_TIMEOUT_MS = Number(process.env.CALL_FINISH_TIMEOUT_MS);


if (process.env.ALLOW_INSECURE_TLS === 'true') {
  process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
}

const alreadyCalledPath = path.join(MOUNT_DIR, 'alreadycalled.json');
const emailKeywordsPath = path.join(MOUNT_DIR, 'emailkeywords.json');
const callLogsPath = path.join(MOUNT_DIR, 'calllogs.txt');
const logPath = path.join(MOUNT_DIR, "logs.txt");


const days = [
  "Pazar",
  "Pazartesi",
  "Salı",
  "Çarşamba",
  "Perşembe",
  "Cuma",
  "Cumartesi",
];

function formatTimestamp() {
  return new Date().toLocaleString('tr-TR', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
    timeZone: "Europe/Istanbul"
  });
}

async function logInfo(...args) {
  await fs.appendFile(logPath, formatTimestamp() + " " + util.format(...args) + '\n', 'utf8');
  logger.info(util.format(...args));
}

async function logWarn(...args) {
  await fs.appendFile(logPath, formatTimestamp() + " WARN: " + util.format(...args) + '\n', 'utf8');
  logger.warn(util.format(...args));
}

async function logError(...args) {
  await fs.appendFile(logPath, formatTimestamp() + " ERROR: " + util.format(...args) + '\n', 'utf8');
  logger.error(util.format(...args));
}

const rateLimiter = rateLimit({
  windowMs: 10 * 1000,
  limit: 2,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  validate: { xForwardedForHeader: false },
});

const app = express();
app.use(helmet());
app.use(express.json({ limit: "10mb" }));
app.use(express.urlencoded({ limit: "10mb", extended: true }));
app.use("/api/postData" + CLINIC_NAME, rateLimiter);
app.use("/api/start" + CLINIC_NAME, rateLimiter);

function toTitleCase(str) {
  return str.replace(/\S+/g, word =>
    word[0].toLocaleUpperCase('tr-TR') + word.slice(1).toLocaleLowerCase('tr-TR')
  );
}

let currentCall = null;
let lastCallWasTransferred = false;

function waitForCurrentCallToStart() {
  return new Promise((resolve, reject) => {
    if (currentCall !== null && currentCall.status === "started") {
      logInfo("start timer reset");
      return resolve();
    }

    currentCall._resolve = resolve;
    currentCall._reject = reject;

    currentCall._timeout = setTimeout(() => {
      reject(new Error("Call start webhook never received. Timeout – continuing to next patient"));
    }, CALL_START_TIMEOUT_MS);
  });
}

function waitForCurrentCallToFinish() {
  return new Promise((resolve, reject) => {
    if (currentCall === null) {
      logInfo("finish timer reset");
      return resolve();
    }

    currentCall._resolve = resolve;
    currentCall._reject = reject;

    currentCall._timeout = setTimeout(() => {
      reject(new Error("Call analyzed webhook never received. Timeout – continuing to next patient"));
    }, CALL_FINISH_TIMEOUT_MS);
  });
}

async function appendPatientId(dateString, patientId) {
  try {
    const raw = await fs.readFile(alreadyCalledPath, 'utf8');
    const json = raw.trim() ? JSON.parse(raw) : {};

    if (!json[dateString]) {
      json[dateString] = { patients: [] };
    }

    if (!Array.isArray(json[dateString].patients)) {
      json[dateString].patients = [];
    }

    if (json[dateString].patients.includes(patientId)) {
      if (debug) logInfo(`"${patientId}" already exists for ${dateString}`);
      return true;
    }

    json[dateString].patients.push(patientId);
    if (debug) logInfo("alreadyCalledPath =", alreadyCalledPath);

    await fs.writeFile(alreadyCalledPath, JSON.stringify(json, null, 2));

    if (debug) logInfo(`Added "${patientId}" to ${dateString}`);
    return false;
  } catch (err) {
    logError(err);
  }
  logError("appendPatientId error, returning true")
  return true;
}

async function updateEmailContext(dateString, patientId, patientFullName, status) {
  try {
    const raw = await fs.readFile(emailKeywordsPath, 'utf8');
    const json = raw.trim() ? JSON.parse(raw) : {};

    if (!json[dateString]) {
      json[dateString] = {};
    }

    if (status !== "justcheck") {

      if (json[dateString][patientId]) {
        const oldStatus = json[dateString][patientId][1];

        json[dateString][patientId] = [patientFullName, status];
        await fs.writeFile(emailKeywordsPath, JSON.stringify(json, null, 2));

        if (debug) logInfo(`Replacing already existing status ${oldStatus} with ${status}`);
      }
      else {
        json[dateString][patientId] = [patientFullName, status];

        await fs.writeFile(emailKeywordsPath, JSON.stringify(json, null, 2));
        if (debug) logInfo(`Added "${patientId}" to ${dateString} as ${status}`);
      }
    }
    else {
      if (json[dateString][patientId]) {
        return json[dateString][patientId][1];
      }
      else {
        return "notfound";
      }
    }
  } catch (err) {
    logError(err);
  }
  return "error";
}

let ongoingAutomation = false;
let callPhase = 0;
let emailBody = [];
let targetDate = "";
let targetDayName = "";
let unsuccessfulCallsRemaining = 0;

async function iterateAppointments(list) {

  ongoingAutomation = true;
  callPhase = 1;
  unsuccessfulCallsRemaining = 0;

  while (callPhase > 0) {
    try {

      if (!Array.isArray(list.body)) {
        logError("Body is not an array, invalid request");
      }

      const sortedList = list.body.sort(
        (a, b) => a.startDate.localeCompare(b.startDate)
      );

      for (const appointment of sortedList) {
        if (!("patient" in appointment)) {
          continue;
        }

        if (debug) logInfo(appointment);

        const patientFirstName = toTitleCase(appointment.patient.firstName);
        const patientFullName = toTitleCase(appointment.patient.fullName);
        const doctorFullName = toTitleCase(appointment.assignee.fullName).replace("Bingol", "Bingöl");

        if (debug) logInfo(patientFullName, doctorFullName);

        if (patientFirstName === "" || patientFullName.toLowerCase().includes("blok") || patientFullName.toLowerCase().includes("öğle")) {
          continue;
        }

        const patientPhoneNumber = appointment.patient.phoneNumber;

        const appointmentStart = new Date(
          new Date(appointment.startDate).toLocaleString("en-US", { timeZone: "Europe/Istanbul" })
        );
        const day = String(appointmentStart.getDate()).padStart(2, "0");
        const month = String(appointmentStart.getMonth() + 1).padStart(2, "0");
        const year = appointmentStart.getFullYear();
        const hours = String(appointmentStart.getHours()).padStart(2, "0");
        const minutes = String(appointmentStart.getMinutes()).padStart(2, "0");

        const dateStr = `${day}.${month}.${year}`;
        const timeStr = `${hours}:${minutes}`;

        targetDate = dateStr;
        targetDayName = days[new Date(appointmentStart).getDay()];
        if (debug) logInfo(dateStr, new Date(appointmentStart).getDay(), targetDayName, timeStr);
        const patientId = appointment.patient.id;

        if (!("phoneNumber" in appointment.patient) || appointment.patient.phoneNumber === "") {
          await updateEmailContext(dateStr, patientId, patientFullName, "nophonenumber");
          continue;
        }

        if (!(appointment.status.code === "waiting" || appointment.status.code === "not_reached")) {
          continue;
        }

        if (debug) logInfo(appointment);

        if (debug) logInfo(appointmentStart);
        if (debug) logInfo(dateStr);
        if (debug) logInfo(timeStr);

        if (callPhase === 1 && await appendPatientId(dateStr, patientId)) {
          if (debug) logInfo(`patient with id ${patientId} has already been called today`);
          continue;
        }
        if (callPhase > 1) {
          const oldCallStatus = await updateEmailContext(dateStr, patientId, patientFullName, "justcheck");
          if (oldCallStatus === "callfailed" || oldCallStatus === "didntpickup" || oldCallStatus === "finishtimeout" || oldCallStatus === "callendedearly") {
            if (debug) logInfo(`patient ${patientId} had the status ${oldCallStatus}, calling them again...`);
          }
          else {
            continue;
          }
        }

        let humanizedTimeStr = "";
        switch (minutes) {
          case "00":
            switch (hours) {
              case "00":
              case "06":
              case "09":
              case "10":
              case "16":
              case "19":
                humanizedTimeStr = "saat " + hours + "da";
                break;
              case "01":
              case "02":
              case "07":
              case "08":
              case "11":
              case "12":
              case "17":
              case "18":
              case "20":
              case "21":
              case "22":
                humanizedTimeStr = "saat " + hours + "de";
                break;
              case "03":
              case "04":
              case "05":
              case "13":
              case "14":
              case "15":
              case "23":
              case "24":
                humanizedTimeStr = "saat " + hours + "te";
                break;
              default:
                humanizedTimeStr = "saat " + hours + "de";
                break;
            }
            break;
          case "15":
            humanizedTimeStr = "saat " + hours + " on beşte";
            break;
          case "30":
            humanizedTimeStr = "saat " + hours + " buçukta";
            break;
          case "45":
            humanizedTimeStr = "saat " + hours + " kırk beşte";
            break;
          default:
            humanizedTimeStr = timeStr;
            break;
        }

        if (debug) logInfo(humanizedTimeStr);

        const sipBody = {
          'token': SIP_TOKEN,
          'caller': CALLER_ID,
          'callee': patientPhoneNumber,
          'header1': patientFullName,
          'header2': targetDayName,
          'header3': humanizedTimeStr,
          'header4': doctorFullName
        };

        const callRequest = await fetch(SIP_URL, {
          method: 'POST',
          body: new URLSearchParams(sipBody),
        });

        await fs.appendFile(callLogsPath, formatTimestamp() + " " + JSON.stringify(sipBody) + '\n', 'utf8');

        const callRequestJson = await callRequest.json();

        if (!("status" in callRequestJson) || (callRequestJson["status"] !== "success")) {
          await updateEmailContext(dateStr, patientId, patientFullName, "callfailed");
          unsuccessfulCallsRemaining += 1;
          if (debug) logInfo("call failed");
          currentCall = null;
          continue;
        }
        if (debug) logInfo(`Ringing: ${patientFullName} (${patientPhoneNumber})`);

        currentCall = {
          patientFullName,
          patientPhoneNumber,
          doctorFullName,
          dateStr,
          timeStr,
          patientId,
          callSid: callRequestJson["unique"],
          status: 'ringing'
        };

        try {
          await waitForCurrentCallToStart();
          if (debug) logInfo(`Call started: ${patientFullName}`);
        } catch (e) {
          if (debug) logWarn(`Timeout: ${patientFullName} (${e.message})`);
          await updateEmailContext(dateStr, patientId, patientFullName, "didntpickup");
          unsuccessfulCallsRemaining += 1;
          continue;
        } finally {
          if (currentCall && currentCall._timeout) {
            clearTimeout(currentCall._timeout);
          }
        }

        try {
          await waitForCurrentCallToFinish();
          if (debug) logInfo(`Call ended: ${patientFullName}`);
        } catch (e) {
          if (debug) logWarn(`Timeout / webhook eksik: ${patientFullName} (${e.message})`);
          await updateEmailContext(dateStr, patientId, patientFullName, "finishtimeout");
          unsuccessfulCallsRemaining += 1;
        } finally {
          if (currentCall && currentCall._timeout) {
            clearTimeout(currentCall._timeout);
          }
        }

        if (lastCallWasTransferred) {
          logInfo("waiting due to the call transfer occupying the receptionist");
          lastCallWasTransferred = false;
          await delay(TRANSFER_WAIT_MS);
        }
      }

    }
    catch (e) {
      logInfo(e.message);
    }

    switch (callPhase) {
      case 1:
        logInfo("Phase 1 complete");
        if (unsuccessfulCallsRemaining === 0) {
          logInfo("no need to go to the next phase, everyone has been called enough times successfully");
          callPhase = 0;
        }
        else {
          logInfo("waiting");
          await delay(PHASE_DELAY_MS);
          callPhase = 2;
          unsuccessfulCallsRemaining = 0;
        }
        break;
      case 2:
        logInfo("Phase 2 complete");
        if (unsuccessfulCallsRemaining === 0) {
          logInfo("no need to go to the next phase, everyone has been called enough times successfully");
          callPhase = 0;
        }
        else {
          logInfo("waiting");
          await delay(PHASE_DELAY_MS);
          callPhase = 3;
          unsuccessfulCallsRemaining = 0;
        }
        break;
      default:
        logInfo("Phase 3 complete");
        callPhase = 0;
        break;
    }
  }

  ongoingAutomation = false;

  logInfo('Constructing email body...');

  try {
    const raw = await fs.readFile(emailKeywordsPath, 'utf8');
    const json = raw.trim() ? JSON.parse(raw) : {};
    if (json?.[targetDate] && Object.keys(json[targetDate]).length > 0) {
      emailBody.push('<p>' + targetDate + ' ' + targetDayName + '</p>');
      emailBody.push('<table border="1" cellpadding="6" cellspacing="0"><tr><th>Hasta Adı</th><th>Durum</th></tr>');
      for (const [, lineToAdd] of Object.entries(json[targetDate])) {
        logInfo(lineToAdd);
        switch (lineToAdd[1]) {
          case "nophonenumber":
            break;
          case "alreadyconfirmed":
            break;
          case "callfailed":
            emailBody.push("<tr><th>" + lineToAdd[0] + "</th><th>Ulaşılamadı - Hata!!!</th></tr>");
            break;
          case "didntpickup":
            emailBody.push("<tr><th>" + lineToAdd[0] + "</th><th>Ulaşılamadı</th></tr>");
            break;
          case "finishtimeout":
            emailBody.push("<tr><th>" + lineToAdd[0] + "</th><th>Ulaşılamadı</th></tr>");
            break;
          case "nocontactpermission":
            break;
          case "affirm":
            emailBody.push("<tr><th>" + lineToAdd[0] + "</th><th>Onay</th></tr>");
            break;
          case "reschedule":
            emailBody.push("<tr><th>" + lineToAdd[0] + "</th><th>Değişim</th></tr>");
            break;
          case "cancel":
            emailBody.push("<tr><th>" + lineToAdd[0] + "</th><th>İptal</th></tr>");
            break;
          case "other":
            emailBody.push("<tr><th>" + lineToAdd[0] + "</th><th>Bilinmiyor</th></tr>");
            break;
          case "callendedearly":
            emailBody.push("<tr><th>" + lineToAdd[0] + "</th><th>Ulaşılamadı - Erken kapandı</th></tr>");
            break;
          default:
            emailBody.push("<tr><th>" + lineToAdd[0] + "</th><th>Ulaşılamadı - ?</th></tr>");
            break;
        }
      }
      emailBody.push("</table>");

      logInfo(emailBody.join("\n"));

      const emailObject = {
        content: emailBody.join(''),
        emailto: EMAIL_RECIPIENT,
        subject: EMAIL_SUBJECT
      };

      logInfo('Sending email');

      await fetch(EMAIL_WEBHOOK, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify(emailObject)
      });

      logInfo('Email sent!');
      emailBody = [];
      logInfo("Automation completed successfully!");
    } else {
      logError("No results to email!");
    }
  }
  catch (err) {
    logError(err);
  }
}

app.post('/api/postData' + CLINIC_NAME, async (req, res) => {
  try {

    const incomingData = req.body;
    if (debug) logInfo("postData webhook received something");
    if (debug) logInfo(incomingData);

    if (!incomingData.call || incomingData.call.agent_id !== AGENT_ID) {
      logInfo("invalid agent");
      return res.status(401).json({ error: "unauthorized agent id" });
    }
    if (!currentCall) {
      logInfo("no call in progress");
      return res.status(401).json({ error: "no call in progress" });
    }

    if (debug) logInfo(currentCall.callSid);
    if (debug) logInfo(incomingData.call.custom_sip_headers["x-voipid"]);
    if (debug) logInfo(incomingData.call.custom_sip_headers["x-header6"]);

    if (!(incomingData.call.custom_sip_headers["x-header6"] === currentCall.callSid || incomingData.call.custom_sip_headers["x-voipid"] === currentCall.callSid)) {
      logInfo("expired call id");
      logInfo(incomingData);
      return res.status(401).json({ error: "expired call id" });
    }

    if ("event" in incomingData) {
      switch (incomingData.event) {
        case "call_started":
          currentCall.status = "started";
          logInfo("call started");
          if (currentCall._resolve) {
            clearTimeout(currentCall._timeout);
            currentCall._resolve();
          }
          return res.status(200).json();
        case "call_ended":
          logInfo("call ended");
          return res.status(200).json();
        case "call_analyzed":
          res.status(200).json();
          logInfo(incomingData.call.call_analysis.custom_analysis_data);
          logInfo("call analyzed: " + incomingData.call.call_analysis.custom_analysis_data.mevcut_randevu_durumu);
          logInfo("The call lasted", incomingData.call.call_cost.total_duration_seconds, "seconds");
          if (incomingData.call.call_cost.total_duration_seconds < 10) {
            await updateEmailContext(currentCall.dateStr, currentCall.patientId, currentCall.patientFullName, "callendedearly");
            unsuccessfulCallsRemaining += 1;
          }
          else {
            switch (incomingData.call.call_analysis.custom_analysis_data.mevcut_randevu_durumu) {
              case "Onay":
                await updateEmailContext(currentCall.dateStr, currentCall.patientId, currentCall.patientFullName, "affirm");
                break;
              case "Değişim":
                await updateEmailContext(currentCall.dateStr, currentCall.patientId, currentCall.patientFullName, "reschedule");
                break;
              case "İptal":
                await updateEmailContext(currentCall.dateStr, currentCall.patientId, currentCall.patientFullName, "cancel");
                break;
              default:
                await updateEmailContext(currentCall.dateStr, currentCall.patientId, currentCall.patientFullName, "other");
                break;
            }
          }
          if (incomingData.call.call_analysis.custom_analysis_data.call_transferred_or_not === "yes") {
            logInfo("call was transferred");
            lastCallWasTransferred = true;
          }
          if (currentCall._resolve) {
            currentCall._resolve();
            clearTimeout(currentCall._timeout);
          }
          currentCall = null;
          return;
        default:
          logInfo("error");
          logInfo(incomingData);
          return res.status(400).json({ error: "The request is not known by the server." });
      }
    }

    if (incomingData.name) {

      switch (incomingData.name) {
        case "retrieve_patient_appointment_1":
          return res.status(200).json({ patient_name: currentCall.patientFullName, date: currentCall.dateStr, time: currentCall.timeStr, doctor: currentCall.doctorFullName });
        default:
          return res.status(400).json({ error: "The request is not known by the server." });
      }
    }
    else {
      return res.status(400).json({ error: "The request is not known by the server." });
    }

  }
  catch (err) {
    logError(err);
    return res.status(500).json({
      error: "Internal server error."
    });
  }
});

app.post('/api/start' + CLINIC_NAME, async (req, res) => {
  if (debug) logInfo(req.body);
  if (ongoingAutomation) {
    return res.status(400).json({ error: "Zaten şu an aramalar yapılıyor" });
  }
  if ((!Array.isArray(req.body.body)) || (req.body.body.length === 0)) {
    return res.status(400).json({ error: "Arama listesi boş" });
  }
  res.status(200).json({ message: "Aramalar başladı" });

  setImmediate(async () => {
    await iterateAppointments(req.body);
  });
});

async function start() {

  logInfo("Program started");

  try {
    app.listen(SERVER_PORT, SERVER_IP, () => {
      logInfo(`Server is running and listening on http://${SERVER_IP}:${SERVER_PORT}`);
    });

  } catch (error) {
    logError("Automation failed:", error.message);
  }
}

start().catch(logError);
