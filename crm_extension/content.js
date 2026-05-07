let popupCreated = false;
let buttonInitialized = false;

function createPopup(container) {
    if (popupCreated) return;
    popupCreated = true;

    const html = `
    <div id="extPopupOverlay">
      <div id="extPopup">
        <div id="popupHeader">
          <h3>Sonexa Arama</h3>
          <button id="closeBtn" aria-label="Kapat">&times;</button>
        </div>
        <div id="popupContent">
          <label for="datePicker">Hedef Gün:</label>
          <input type="date" id="datePicker" required>
          <button id="fetchBtn">Sonexa Arama Menüsü</button>
          <div id="status"></div>
        </div>
      </div>
    </div>
    <style>
      #extPopupOverlay {
        position: fixed;
        inset: 0;
        background: rgba(0, 0, 0, 0.5);
        z-index: 999999;
        display: flex;
        justify-content: center;
        align-items: center;
        animation: fadeIn 0.2s ease;
      }

      @keyframes fadeIn {
        from { opacity: 0; }
        to { opacity: 1; }
      }

      #extPopup {
        background: white;
        padding: 0;
        border-radius: 12px;
        width: 320px;
        font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;
        box-shadow: 0 4px 20px rgba(0, 0, 0, 0.15);
        animation: slideUp 0.3s ease;
      }

      @keyframes slideUp {
        from { transform: translateY(20px); opacity: 0; }
        to { transform: translateY(0); opacity: 1; }
      }

      #popupHeader {
        display: flex;
        justify-content: space-between;
        align-items: center;
        padding: 16px 20px;
        border-bottom: 1px solid #e0e0e0;
      }

      #popupHeader h3 {
        margin: 0;
        font-size: 18px;
        color: #333;
      }

      #closeBtn {
        background: none;
        border: none;
        font-size: 28px;
        color: #666;
        cursor: pointer;
        padding: 0;
        width: 32px;
        height: 32px;
        display: flex;
        align-items: center;
        justify-content: center;
        border-radius: 4px;
        transition: background 0.2s;
      }

      #closeBtn:hover {
        background: #f0f0f0;
      }

      #popupContent {
        padding: 20px;
      }

      #extPopup label {
        display: block;
        margin-bottom: 8px;
        font-weight: 500;
        color: #555;
        font-size: 14px;
      }

      #extPopup input[type="date"] {
        width: 100%;
        padding: 10px;
        border: 1px solid #ddd;
        border-radius: 6px;
        margin-bottom: 16px;
        font-size: 14px;
        box-sizing: border-box;
        transition: border-color 0.2s;
      }

      #extPopup input[type="date"]:focus {
        outline: none;
        border-color: #1a73e8;
      }

      #extPopup button#fetchBtn {
        width: 100%;
        padding: 12px;
        background: #1a73e8;
        color: white;
        border: none;
        border-radius: 6px;
        cursor: pointer;
        font-size: 15px;
        font-weight: 500;
        transition: background 0.2s;
      }

      #extPopup button#fetchBtn:hover {
        background: #1557b0;
      }

      #extPopup button#fetchBtn:active {
        transform: scale(0.98);
      }

      #extPopup button#fetchBtn:disabled {
        background: #ccc;
        cursor: not-allowed;
      }

      #status {
        margin-top: 12px;
        padding: 8px;
        border-radius: 4px;
        font-size: 13px;
        text-align: center;
        min-height: 20px;
      }

      #status.loading {
        color: #1a73e8;
      }

      #status.error {
        background: #fee;
        color: #c00;
      }

      #status.success {
        background: #efe;
        color: #060;
      }
    </style>
    `;

    container.insertAdjacentHTML("beforeend", html);

    // Set default date to tomorrow
    const tomorrow = new Date();
    tomorrow.setDate(tomorrow.getDate() + 1);
    const dateString = tomorrow.toISOString().split('T')[0];
    document.getElementById("datePicker").value = dateString;

    // Close button handler
    document.getElementById('closeBtn').addEventListener('click', closePopup);

    // Fetch button handler
    document.getElementById('fetchBtn').addEventListener('click', async () => {
        const dateInput = document.getElementById('datePicker');
        const date = dateInput.value;
        const statusEl = document.getElementById('status');
        const fetchBtn = document.getElementById('fetchBtn');

        if (!date) {
            statusEl.textContent = "Lütfen bir tarih seçin.";
            statusEl.className = "error";
            return;
        }

        statusEl.textContent = "Lütfen Bekleyin...";
        statusEl.className = "loading";
        fetchBtn.disabled = true;

        try {
            chrome.runtime.sendMessage({ action: "fetchData", date }, (response) => {
                fetchBtn.disabled = false;
                if (chrome.runtime.lastError) {
                    statusEl.textContent = "Bağlantı hatası: " + chrome.runtime.lastError.message;
                    statusEl.className = "error";
                } else if (response && response.success) {
                    statusEl.textContent = "Başarılı!";
                    statusEl.className = "success";
                } else {
                    statusEl.textContent = response?.error || "Bir hata oluştu";
                    statusEl.className = "error";
                }
            });
        } catch (error) {
            fetchBtn.disabled = false;
            statusEl.textContent = "Hata: " + error.message;
            statusEl.className = "error";
        }
    });

    // Close when clicking overlay
    document.getElementById("extPopupOverlay").addEventListener("click", (e) => {
        if (e.target.id === "extPopupOverlay") {
            closePopup();
        }
    });

    // Close on Escape key
    document.addEventListener('keydown', handleEscape);
}

function closePopup() {
    const overlay = document.getElementById("extPopupOverlay");
    if (overlay) {
        overlay.remove();
    }
    popupCreated = false;
    document.removeEventListener('keydown', handleEscape);
}

function handleEscape(e) {
    if (e.key === 'Escape') {
        closePopup();
    }
}

function isCorrectPage() {
    const url = window.location.href;
    return url.includes('/takvim') || url.includes('/calendar');
}

function tryInitializeButton() {
    // Check if we're on the correct page
    if (!isCorrectPage()) {
        // If button exists but we're on wrong page, remove it
        if (buttonInitialized) {
            const existingBtn = document.getElementById("SonexaButton");
            if (existingBtn) {
                existingBtn.remove();
            }
            buttonInitialized = false;
        }
        return;
    }

    // Check if button already exists
    if (buttonInitialized || document.getElementById("SonexaButton")) {
        return;
    }

    const xpath = '//*[@id="root"]/div[1]/div[2]/div[3]/div/div/div/div/div[1]/div[1]';
    const element = document.evaluate(
        xpath,
        document,
        null,
        XPathResult.FIRST_ORDERED_NODE_TYPE,
        null
    ).singleNodeValue;

    if (!element) {
        return; // Element not found yet
    }

    // Element found, create button
    buttonInitialized = true;

    const btn = document.createElement("button");
    btn.style.cssText = `
        background-color: #ff00ff;
        color: white;
        border: none;
        padding: 8px 16px;
        border-radius: 6px;
        cursor: pointer;
        font-weight: 500;
        transition: all 0.2s;
        margin-left: 8px;
    `;
    btn.textContent = "Sonexa";
    btn.id = "SonexaButton";

    // Hover effect
    btn.addEventListener('mouseenter', () => {
        btn.style.backgroundColor = "#dd00dd";
        btn.style.transform = "scale(1.05)";
    });
    btn.addEventListener('mouseleave', () => {
        btn.style.backgroundColor = "#ff00ff";
        btn.style.transform = "scale(1)";
    });

    element.appendChild(btn);

    // Show popup when clicked
    btn.addEventListener("click", () => createPopup(element));

    console.log("Sonexa button initialized successfully");
}

// Initialize on load
tryInitializeButton();

// Watch for DOM changes (for SPA navigation)
const observer = new MutationObserver((mutations) => {
    // Reset flag if button disappears
    if (buttonInitialized && !document.getElementById("SonexaButton")) {
        buttonInitialized = false;
        console.log("Sonexa button removed, resetting flag");
    }

    // Try to initialize button
    tryInitializeButton();
});

// Start observing the document body for changes
observer.observe(document.body, {
    childList: true,
    subtree: true
});

// Also listen for URL changes (for SPAs)
let lastUrl = location.href;
new MutationObserver(() => {
    const url = location.href;
    if (url !== lastUrl) {
        lastUrl = url;
        buttonInitialized = false;
        console.log("URL changed to:", url);
        setTimeout(tryInitializeButton, 500); // Small delay for DOM to settle
    }
}).observe(document.querySelector('head > title'), {
    childList: true,
    subtree: true
});

// Additional URL change listener using popstate
window.addEventListener('popstate', () => {
    buttonInitialized = false;
    console.log("Popstate event - URL:", location.href);
    setTimeout(tryInitializeButton, 500);
});

// Intercept pushState and replaceState for complete SPA coverage
const originalPushState = history.pushState;
const originalReplaceState = history.replaceState;

history.pushState = function() {
    originalPushState.apply(this, arguments);
    buttonInitialized = false;
    console.log("PushState - URL:", location.href);
    setTimeout(tryInitializeButton, 500);
};

history.replaceState = function() {
    originalReplaceState.apply(this, arguments);
    buttonInitialized = false;
    console.log("ReplaceState - URL:", location.href);
    setTimeout(tryInitializeButton, 500);
};

console.log("Sonexa extension loaded and watching for changes");
