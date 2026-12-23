/**
 * Shared iOS shell bridge for Go Taxation Suite and GoTaxation Hub.
 *
 * No-ops in a browser and in either Android app. The native plugin exists
 * only inside a Capacitor iOS shell (Capacitor.getPlatform() === "ios", or
 * user agent GoTaxationSuiteApp / GoDriverHubApp on iPhone). The Android Hub
 * token DriverHubApp is not an iOS shell.
 */
(function () {
  "use strict";

  var SUITE_BUNDLE_ID = "com.gotaxation.suite";
  var HUB_BUNDLE_ID = "com.gotaxation.godriverhub";

  function userAgent() {
    try {
      return String((navigator && navigator.userAgent) || "");
    } catch {
      return "";
    }
  }

  function isIosSuiteShell() {
    try {
      var cap = window.Capacitor;
      if (cap && typeof cap.getPlatform === "function" && cap.getPlatform() === "ios") return true;
      var ua = userAgent();
      if (!/iPhone|iPad|iPod/i.test(ua)) return false;
      if (/\bGoTaxationSuiteApp\b/i.test(ua)) return true;
      if (/\bGoDriverHubApp\b/i.test(ua)) return true;
    } catch {
      return false;
    }
    return false;
  }

  function iosBundleId() {
    var ua = userAgent();
    if (/\bGoDriverHubApp\b/i.test(ua)) return HUB_BUNDLE_ID;
    if (/\bGoTaxationSuiteApp\b/i.test(ua)) return SUITE_BUNDLE_ID;
    var host = "";
    try {
      host = String(window.location.hostname || "").toLowerCase();
    } catch {
      host = "";
    }
    if (
      host === "haulage-finance.onrender.com" ||
      host === "godriverhub.com" ||
      host === "www.godriverhub.com" ||
      host === "gotaxationhub.com" ||
      host === "www.gotaxationhub.com"
    ) {
      return HUB_BUNDLE_ID;
    }
    return SUITE_BUNDLE_ID;
  }

  if (!isIosSuiteShell()) return;

  document.documentElement.classList.add("ios-suite-shell");

  var API = window.location.origin + "/api/haulage";
  var BUNDLE_ID = iosBundleId();

  function plugin() {
    var cap = window.Capacitor;
    if (!cap || typeof cap.registerPlugin !== "function") return null;
    if (!plugin.instance) plugin.instance = cap.registerPlugin("SuiteShell");
    return plugin.instance;
  }

  function notify(message) {
    if (typeof window.toast === "function") window.toast(message);
  }

  function fileFromBase64(base64, filename) {
    var binary = atob(base64);
    var bytes = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return new File([bytes], filename, { type: "image/jpeg", lastModified: Date.now() });
  }

  function uploadScannedFile(purpose, base64) {
    var income = purpose === "income";
    var filename = income ? "payslip-scan-" + Date.now() + ".jpg" : "receipt-scan-" + Date.now() + ".jpg";
    var file = fileFromBase64(base64, filename);
    var upload = income ? window.uploadIncomeFile : window.uploadReceiptFile;
    if (typeof upload !== "function") {
      notify("Could not start upload — refresh and try again");
      return Promise.resolve();
    }
    return Promise.resolve(upload(file));
  }

  function scanAndUpload(purpose) {
    var native = plugin();
    if (!native || typeof native.scanReceipt !== "function") {
      notify("Document scanner is not available — use Upload file");
      return;
    }
    native
      .scanReceipt()
      .then(function (result) {
        if (!result || !result.base64) return null;
        return uploadScannedFile(purpose, result.base64);
      })
      .catch(function (err) {
        var message = String((err && (err.message || err.code)) || err || "");
        if (/cancel/i.test(message)) return;
        notify(message || "Could not scan that document — use Upload file");
      });
  }

  document.addEventListener(
    "click",
    function (event) {
      var target = event.target;
      if (!target || typeof target.closest !== "function") return;
      var button = target.closest("#pick-receipt-camera, #pick-income-camera");
      if (!button) return;
      event.preventDefault();
      event.stopPropagation();
      scanAndUpload(button.id === "pick-income-camera" ? "income" : "expense");
    },
    true
  );

  function openScreen(screen) {
    var name = String(screen || "").toLowerCase();
    var view = "dashboard";
    if (
      name === "bas" ||
      name === "gst" ||
      name === "tax" ||
      name === "tax-deadline" ||
      name === "tax_deadline" ||
      name === "eofy" ||
      name === "deadline"
    ) {
      view = "report";
    } else if (name === "expenses" || name === "receipt" || name === "receipts") view = "expenses";
    else if (name === "income") view = "income";
    else if (name === "forecast") view = "forecast";
    else if (name === "profile" || name === "reminders") view = "profile";
    if (typeof window.setView === "function") window.setView(view);
    if (name === "bas" || name === "gst") {
      var bas = document.getElementById("bas-quarter") || document.getElementById("eofy-pro-plus-tools");
      if (bas && typeof bas.scrollIntoView === "function") bas.scrollIntoView({ block: "start" });
    }
  }

  function watchPush() {
    var native = plugin();
    if (!native) return;
    if (typeof native.addListener === "function") {
      native.addListener("pushOpened", function (event) {
        openScreen(event && event.screen);
      });
    }
    if (typeof native.pendingPushScreen === "function") {
      native
        .pendingPushScreen()
        .then(function (result) {
          if (result && result.screen) openScreen(result.screen);
        })
        .catch(function () {});
    }
  }

  function postDevice(body) {
    return fetch(API + "/push/devices", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok) throw new Error(data.error || "Could not save reminders");
        return data;
      });
    });
  }

  function selectedTopics(panel) {
    var topics = [];
    if (panel.querySelector("[data-ios-topic='bas']").checked) topics.push("bas");
    if (panel.querySelector("[data-ios-topic='tax_deadline']").checked) topics.push("tax_deadline");
    return topics;
  }

  function setStatus(panel, text) {
    var status = panel.querySelector("[data-ios-status]");
    if (status) status.textContent = text || "";
  }

  function saveReminders(panel) {
    var native = plugin();
    var topics = selectedTopics(panel);
    if (!native || typeof native.registerPush !== "function") {
      setStatus(panel, "Reminders are not available on this device.");
      return;
    }
    if (!topics.length) {
      var known = panel.getAttribute("data-token") || "";
      if (!known) {
        setStatus(panel, "Reminders are off.");
        return;
      }
      postDevice({
        token: known,
        platform: "ios",
        bundleId: BUNDLE_ID,
        enabled: false,
        topics: [],
      })
        .then(function () {
          panel.removeAttribute("data-token");
          setStatus(panel, "Reminders are off.");
        })
        .catch(function (err) {
          setStatus(panel, err.message || "Could not turn reminders off.");
        });
      return;
    }
    setStatus(panel, "Asking for notification permission…");
    native
      .registerPush()
      .then(function (result) {
        if (!result || !result.granted) {
          setStatus(panel, "Notifications stay off until you allow them. The app still works without them.");
          return null;
        }
        if (!result.token) {
          setStatus(panel, result.error || "Apple did not return a device token yet. Try again in a moment.");
          return null;
        }
        panel.setAttribute("data-token", result.token);
        return postDevice({
          token: result.token,
          platform: "ios",
          bundleId: BUNDLE_ID,
          enabled: true,
          topics: topics,
        });
      })
      .then(function (saved) {
        if (!saved) return;
        setStatus(panel, "Reminders are on for this iPhone. They do not include your figures or receipt photos.");
      })
      .catch(function (err) {
        var message = String((err && err.message) || err || "");
        if (/cancel|denied/i.test(message)) {
          setStatus(panel, "Notifications stay off until you allow them. The app still works without them.");
          return;
        }
        setStatus(panel, message || "Could not turn reminders on.");
      });
  }

  function kindLabel(kind) {
    if (kind === "faceID") return "Face ID";
    if (kind === "touchID") return "Touch ID";
    return "Face ID or Touch ID";
  }

  function refreshBiometric(panel) {
    var native = plugin();
    var button = panel.querySelector("[data-ios-biometric]");
    if (!native || !button || typeof native.biometricStatus !== "function") return;
    native
      .biometricStatus()
      .then(function (status) {
        var kind = kindLabel(status && status.kind);
        button.textContent = status && status.enabled ? "Turn off " + kind + " unlock" : "Unlock with " + kind;
        button.setAttribute("data-enabled", status && status.enabled ? "1" : "0");
        if (status && status.available === false) {
          setStatus(panel, kind + " is not set up on this iPhone.");
        }
      })
      .catch(function () {});
  }

  function toggleBiometric(panel) {
    var native = plugin();
    var button = panel.querySelector("[data-ios-biometric]");
    if (!native || !button || typeof native.setBiometricUnlock !== "function") return;
    var enable = button.getAttribute("data-enabled") !== "1";
    native
      .setBiometricUnlock({ enabled: enable })
      .then(function () {
        refreshBiometric(panel);
        setStatus(
          panel,
          enable
            ? "This iPhone will ask for Face ID or Touch ID before showing your records. Sign-out is unchanged."
            : "Face ID unlock is off."
        );
      })
      .catch(function (err) {
        var message = String((err && err.message) || "");
        if (/cancel/i.test(message)) return;
        setStatus(panel, message || "Could not change Face ID unlock.");
      });
  }

  function ensurePanel() {
    if (document.getElementById("ios-suite-panel")) return;
    var loggedIn = document.getElementById("auth-logged-in");
    if (!loggedIn) return;
    var panel = document.createElement("div");
    panel.id = "ios-suite-panel";
    panel.className = "profile-security form-grid";
    panel.innerHTML =
      '<h3 class="span-2 profile-section-title">This iPhone</h3>' +
      '<p class="muted span-2">Optional. The app works if you leave both off. Reminders are for BAS and tax dates only, and do not include income, tax figures or receipt photos.</p>' +
      '<label class="span-2"><input type="checkbox" data-ios-topic="bas" /> BAS due dates</label>' +
      '<label class="span-2"><input type="checkbox" data-ios-topic="tax_deadline" /> Tax deadlines</label>' +
      '<div class="span-2 form-actions">' +
      '<button type="button" class="btn secondary small" data-ios-save-push>Save reminders</button>' +
      '<button type="button" class="btn secondary small" data-ios-biometric>Unlock with Face ID or Touch ID</button>' +
      "</div>" +
      '<p class="muted span-2" data-ios-status role="status"></p>';
    var billing = document.getElementById("billing-panel");
    if (billing && billing.parentNode === loggedIn) loggedIn.insertBefore(panel, billing.nextSibling);
    else loggedIn.appendChild(panel);
    panel.querySelector("[data-ios-save-push]").addEventListener("click", function () {
      saveReminders(panel);
    });
    panel.querySelector("[data-ios-biometric]").addEventListener("click", function () {
      toggleBiometric(panel);
    });
    refreshBiometric(panel);
  }

  function syncSignedIn() {
    fetch(API + "/auth/me", { credentials: "same-origin" })
      .then(function (res) {
        return res.ok ? res.json() : null;
      })
      .then(function (data) {
        if (!data) return;
        var native = plugin();
        if (!data.user && native && typeof native.setBiometricUnlock === "function") {
          native.setBiometricUnlock({ enabled: false }).catch(function () {});
          return;
        }
        if (data.user) ensurePanel();
      })
      .catch(function () {});
  }

  function start() {
    watchPush();
    syncSignedIn();
    window.addEventListener("haulage:auth-logout", function () {
      var native = plugin();
      if (native && typeof native.setBiometricUnlock === "function") {
        native.setBiometricUnlock({ enabled: false }).catch(function () {});
      }
    });
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", start);
  else start();
})();
