/**
 * Native in-app purchase bridge for the iOS StoreKit shells and Android
 * Play Billing shells. No-ops in a desktop or mobile browser, which keep Stripe.
 */
(function () {
  "use strict";

  var pending = {};
  var seq = 0;

  function ua() {
    try {
      return String((navigator && navigator.userAgent) || "");
    } catch {
      return "";
    }
  }

  function isIosShell() {
    try {
      var cap = window.Capacitor;
      if (cap && typeof cap.getPlatform === "function" && cap.getPlatform() === "ios") return true;
      var agent = ua();
      if (!/iPhone|iPad|iPod/i.test(agent)) return false;
      return /\bGoTaxationSuiteApp\b/i.test(agent) || /\bGoDriverHubApp\b/i.test(agent);
    } catch {
      return false;
    }
  }

  function isAndroidShell() {
    if (window.GoTaxPlayBillingNative && typeof window.GoTaxPlayBillingNative.available === "function") {
      try {
        return Boolean(window.GoTaxPlayBillingNative.available());
      } catch {
        return true;
      }
    }
    return /\bDriverHubApp\b/i.test(ua()) && !isIosShell();
  }

  function iosPlugin() {
    var cap = window.Capacitor;
    if (!cap || typeof cap.registerPlugin !== "function") return null;
    if (!iosPlugin.instance) iosPlugin.instance = cap.registerPlugin("SuiteShell");
    return iosPlugin.instance;
  }

  window.__goTaxPlayBillingResult = function (requestId, payload) {
    var waiter = pending[requestId];
    if (!waiter) return;
    delete pending[requestId];
    waiter(payload || {});
  };

  function playCall(method, args) {
    return new Promise(function (resolve, reject) {
      var native = window.GoTaxPlayBillingNative;
      if (!native || typeof native[method] !== "function") {
        reject(new Error("Google Play Billing is not available in this app build."));
        return;
      }
      var id = "iap-" + Date.now() + "-" + ++seq;
      pending[id] = function (payload) {
        if (payload && payload.cancelled) {
          reject(new Error("cancelled"));
          return;
        }
        if (payload && payload.ok === false) {
          reject(new Error(payload.error || "Play Billing failed."));
          return;
        }
        resolve(payload || {});
      };
      try {
        native[method].apply(native, [id].concat(args || []));
      } catch (err) {
        delete pending[id];
        reject(err);
      }
    });
  }

  function platform() {
    if (isIosShell()) {
      var plugin = iosPlugin();
      if (plugin && typeof plugin.purchaseProduct === "function") return "apple";
      return null;
    }
    if (window.GoTaxPlayBillingNative) return "google";
    return null;
  }

  async function listProducts(catalog) {
    var kind = platform();
    if (kind === "apple") {
      var ids = ((catalog && catalog.apple) || []).map(function (row) { return row.productId; });
      var plugin = iosPlugin();
      var result = await plugin.listProducts({ productIds: ids });
      return (result && result.products) || [];
    }
    if (kind === "google") {
      var googleIds = [];
      ((catalog && catalog.google) || []).forEach(function (row) {
        if (googleIds.indexOf(row.productId) === -1) googleIds.push(row.productId);
      });
      var play = await playCall("queryProducts", [JSON.stringify(googleIds)]);
      return (play && play.products) || [];
    }
    return [];
  }

  async function purchase(opts) {
    var kind = platform();
    if (kind === "apple") {
      var plugin = iosPlugin();
      return plugin.purchaseProduct({
        productId: opts.productId,
        appAccountToken: opts.appAccountToken || "",
      });
    }
    if (kind === "google") {
      return playCall("purchase", [opts.productId, opts.basePlanId || "", opts.appAccountToken || ""]);
    }
    throw new Error("In-app purchases are not available here.");
  }

  async function restore() {
    var kind = platform();
    if (kind === "apple") {
      var plugin = iosPlugin();
      return plugin.restorePurchases();
    }
    if (kind === "google") {
      return playCall("restore", []);
    }
    throw new Error("Restore is not available here.");
  }

  async function manage(opts) {
    var kind = platform();
    if (kind === "apple") {
      var plugin = iosPlugin();
      return plugin.manageSubscriptions();
    }
    if (kind === "google") {
      var native = window.GoTaxPlayBillingNative;
      var url =
        native && typeof native.manageUrl === "function"
          ? native.manageUrl((opts && opts.productId) || "")
          : "https://play.google.com/store/account/subscriptions";
      window.location.href = url;
      return { opened: true };
    }
    throw new Error("Manage billing is not available here.");
  }

  window.haulageNativeIap = {
    platform: platform,
    isNativeIap: function () { return Boolean(platform()); },
    isIosShell: isIosShell,
    isAndroidShell: isAndroidShell,
    listProducts: listProducts,
    purchase: purchase,
    restore: restore,
    manage: manage,
  };
})();
