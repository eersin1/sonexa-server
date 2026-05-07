# Sonexa Server Medicasimple Variant

An automated appointment reminder system that calls patients via VoIP, tracks outcomes, and sends an email summary at the end. Designed for use with Medicasimple clinic software.

---

## app.js

The server is built with Express and exposes two API endpoints. All configuration is loaded from environment variables.

### Environment variables

| Variable | Description |
|---|---|
| `CLINIC_NAME` | Appended to API route names to namespace the endpoints |
| `SERVER_IP` | IP address the server binds to |
| `SERVER_PORT` | Port the server listens on |
| `SIP_URL` | VoIP service endpoint for initiating calls |
| `SIP_TOKEN` | Authentication token for the VoIP service |
| `CALLER_ID` | Phone number shown to patients when called |
| `AGENT_ID` | AI agent ID used to validate incoming webhooks |
| `EMAIL_WEBHOOK` | Webhook URL for sending the result email |
| `EMAIL_RECIPIENT` | Email address to receive the summary |
| `EMAIL_SUBJECT` | Subject line for the summary email |
| `MOUNT_DIR` | Directory for persistent data files (default: `/data`) |
| `PHASE_DELAY_MS` | Wait time in milliseconds between call phases |
| `TRANSFER_WAIT_MS` | Extra wait after a call is transferred to a receptionist |
| `CALL_START_TIMEOUT_MS` | Max wait for a call-started webhook before skipping |
| `CALL_FINISH_TIMEOUT_MS` | Max wait for a call-analyzed webhook before skipping |
| `DEBUG` | Set to `true` to enable verbose logging |
| `ALLOW_INSECURE_TLS` | Set to `true` to disable TLS certificate validation |

### Data files (in MOUNT_DIR)

- `alreadycalled.json` — tracks which patients have been called on each date to avoid duplicates
- `emailkeywords.json` — stores each patient's call outcome for the email summary
- `calllogs.txt` — raw log of every call request sent to the VoIP service
- `logs.txt` — general application log with timestamps

### POST /api/start{CLINIC_NAME}

Accepts a JSON body with a `body` array of appointment objects pulled from Medicasimple. Triggers the automated calling sequence and returns immediately while the process runs in the background.

The calling sequence runs in up to three phases. Phase 1 calls every patient on the list who has not already been called that day. If any calls failed or went unanswered, the server waits `PHASE_DELAY_MS` and enters Phase 2, retrying only those patients. Phase 3 works the same way. Patients whose calls were answered successfully are not retried.

For each appointment the server:
1. Skips patients with no phone number, a blocked/lunch slot name, or a status other than `waiting` or `not_reached`
2. Builds a Turkish-language humanized time string (e.g. "saat 10da", "saat 14 buçukta")
3. Sends the call request to the VoIP service with the patient name, appointment day, time, and doctor name as headers
4. Waits for a `call_started` webhook, then waits for a `call_analyzed` webhook
5. Records the outcome (affirm, reschedule, cancel, didntpickup, callendedearly, etc.)
6. If the call was transferred, waits an extra `TRANSFER_WAIT_MS` before the next call

After all phases complete, the server builds an HTML table of outcomes and sends it to the configured email webhook.

### POST /api/postData{CLINIC_NAME}

Receives webhook events from the VoIP/AI agent during a call. Validates the agent ID and call ID, then handles three event types:

- `call_started` — unblocks the start-wait promise so the next step begins
- `call_ended` — acknowledged but no action taken
- `call_analyzed` — reads the AI agent's custom analysis (`mevcut_randevu_durumu`) to determine outcome, checks call duration (calls under 10 seconds are marked as ended early), and unblocks the finish-wait promise

Also handles a tool call named `retrieve_patient_appointment_1`, which returns the current patient's name, date, time, and doctor to the AI agent mid-call.

Both endpoints are rate-limited to 2 requests per 10 seconds.

---

## Chrome Extension (crm_extension/)

A Chrome extension that acts as a bridge between the Medicasimple web app and the Sonexa server.

### What it does

- Injects a "Sonexa" button into the Medicasimple calendar page
- When clicked, shows a popup where the user selects a target date
- Reads the user's `accessToken` from localStorage and fetches that day's appointments from the Medicasimple API
- Opens a dashboard where the user can review and deselect individual patients per doctor group before sending
- Sends the selected appointment list to the Sonexa server to start the automated calling sequence

### Files

| File | Role |
|---|---|
| `manifest.json` | Extension manifest; declares permissions and host access |
| `content.js` | Injected into the Medicasimple calendar page; adds the button and popup UI |
| `background.js` | Service worker; handles API fetching and posting to the Sonexa server |
| `popup.html / popup.js` | Extension popup (toolbar icon); alternative date picker entry point |
| `dashboard.html / dashboard.js` | Full-page review UI; shows appointments grouped by doctor with checkboxes |

### Configuration required before use

Before loading the extension, set the following placeholders in `background.js`:

- `CLINIC_ID` — your numeric clinic ID for the Medicasimple API
- `assigneeIds` — array of doctor/assignee IDs whose appointments should be fetched
- `SERVER_URL` — base URL of the Sonexa server (e.g. `http://192.168.1.10:5001`)

Also update `SERVER_URL/*` in `manifest.json` under `host_permissions` to match the actual server address.

### Installing the extension

1. Open Chrome and go to `chrome://extensions`
2. Enable Developer mode
3. Click "Load unpacked" and select the `crm_extension/` folder
