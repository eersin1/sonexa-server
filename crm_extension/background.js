chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {

    if (message.action === "fetchData") {
        chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
            const tabId = tabs[0].id;
            handleFetch(message.date, tabId, sendResponse);
        });

        return true;
    }

    else if (message.action === "sendPost") {
        handlePost(message.filteredData, sendResponse);
        return true;
    }
});


function toUnixGmtPlus3(dateStr) {
    const date = new Date(`${dateStr}T00:00:00+03:00`);
    return Math.floor(date.getTime());
}

async function handleFetch(date, tabId, sendResponse) {
    try {
        await chrome.storage.session.clear();

        const results = await chrome.scripting.executeScript({
            target: { tabId },
            func: () => localStorage.getItem('accessToken')
        });

        const token = results[0]?.result;

        if (!token) {
            sendResponse({
                success: false,
                error: "No accessToken found in localStorage."
            });
            await openDashboard();
            return;
        }

        const response = await fetch(
            "https://backend.medicasimple.com/0.0.1/appointment/filter",
            {
                headers: {
                    accept: "application/json, text/plain, */*",
                    authorization: `Bearer ${token}`,
                    clinic: "CLINIC_ID", // Replace with your clinic ID
                    "content-type": "application/json;charset=UTF-8"
                },
                body: JSON.stringify({
                    startDate: toUnixGmtPlus3(date),
                    endDate: toUnixGmtPlus3(date) + 24 * 60 * 60 * 1000,
                    assigneeIds: [] // Replace with your doctor/assignee IDs, e.g. [12345, 67890]
                }),
                method: "POST"
            }
        );

        if (!response.ok) {
            throw new Error(`API error: ${response.status}`);
        }

        const data = await response.json();

        await chrome.storage.session.set({ responseData: data });
        await openDashboard();

        sendResponse({ success: true });

    } catch (error) {
        console.error(error);

        await chrome.storage.session.set({
            responseError: error.message || "Unknown error"
        });

        await openDashboard();

        sendResponse({
            success: false,
            error: error.message || "Unknown error"
        });
    }
}


async function handlePost(filteredData, sendResponse) {
    try {
        const postUrl = "SERVER_URL/api/startCLINICNAME"; // Replace SERVER_URL with your server address

        const response = await fetch(postUrl, {
            method: "POST",
            headers: {
                "Content-Type": "application/json"
            },
            body: JSON.stringify(filteredData)
        });

        if (!response.ok) {
            const errText = await response.text();
            throw new Error(`POST failed: ${response.status} ${errText || response.statusText}`);
        }

        const result = await response.json().catch(() => ({})); // Optional: parse response if JSON

        sendResponse({ success: true, result });
    } catch (error) {
        console.error(error);
        sendResponse({ error: error.message || "Unknown POST error" });
    }
}

async function openDashboard() {
    const url = chrome.runtime.getURL("dashboard.html");
    await chrome.tabs.create({ url });
}
