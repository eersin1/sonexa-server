const tomorrow = new Date();
tomorrow.setDate(tomorrow.getDate() + 1);

const yyyy = tomorrow.getFullYear();
const mm = String(tomorrow.getMonth() + 1).padStart(2, '0');
const dd = String(tomorrow.getDate()).padStart(2, '0');

document.getElementById('datePicker').value = `${yyyy}-${mm}-${dd}`;
document.getElementById('fetchBtn').addEventListener('click', async () => {
  const date = document.getElementById('datePicker').value;
  const statusEl = document.getElementById('status');

  if (!date) {
    statusEl.textContent = "Please select a date.";
    return;
  }

  statusEl.textContent = "Processing...";

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) {
    statusEl.textContent = "No active tab found.";
    return;
  }

  chrome.runtime.sendMessage({ action: "fetchData", date });
});
