package com.gotaxation.godriverhub

import android.app.Activity
import android.webkit.JavascriptInterface
import android.webkit.WebView
import com.android.billingclient.api.AcknowledgePurchaseParams
import com.android.billingclient.api.BillingClient
import com.android.billingclient.api.BillingClientStateListener
import com.android.billingclient.api.BillingFlowParams
import com.android.billingclient.api.BillingResult
import com.android.billingclient.api.PendingPurchasesParams
import com.android.billingclient.api.ProductDetails
import com.android.billingclient.api.Purchase
import com.android.billingclient.api.PurchasesUpdatedListener
import com.android.billingclient.api.QueryProductDetailsParams
import com.android.billingclient.api.QueryPurchasesParams
import org.json.JSONArray
import org.json.JSONObject

/**
 * Google Play Billing for the Hub WebView. Stripe stays blocked in the shell;
 * this bridge is the only purchase path inside the Android app.
 */
class PlayBillingManager(
    private val activity: Activity,
    private val webViewProvider: () -> WebView?,
) : PurchasesUpdatedListener {
    private val productDetails = mutableMapOf<String, ProductDetails>()
    private var pendingCallback: String? = null

    private val client: BillingClient = BillingClient.newBuilder(activity)
        .setListener(this)
        .enablePendingPurchases(
            PendingPurchasesParams.newBuilder().enableOneTimeProducts().build()
        )
        .enableAutoServiceReconnection()
        .build()

    fun start() {
        if (client.isReady) return
        client.startConnection(object : BillingClientStateListener {
            override fun onBillingSetupFinished(result: BillingResult) {}
            override fun onBillingServiceDisconnected() {}
        })
    }

    inner class JsBridge {
        @JavascriptInterface
        fun available(): Boolean = true

        @JavascriptInterface
        fun queryProducts(requestId: String, productIdsJson: String) {
            ensureReady {
                val ids = JSONArray(productIdsJson)
                val products = mutableListOf<QueryProductDetailsParams.Product>()
                for (i in 0 until ids.length()) {
                    products.add(
                        QueryProductDetailsParams.Product.newBuilder()
                            .setProductId(ids.getString(i))
                            .setProductType(BillingClient.ProductType.SUBS)
                            .build()
                    )
                }
                val params = QueryProductDetailsParams.newBuilder().setProductList(products).build()
                client.queryProductDetailsAsync(params) { result, detailsResult ->
                    val out = JSONObject()
                    out.put("ok", result.responseCode == BillingClient.BillingResponseCode.OK)
                    val rows = JSONArray()
                    val list = detailsResult.productDetailsList ?: emptyList()
                    for (details in list) {
                        productDetails[details.productId] = details
                        val offers = details.subscriptionOfferDetails ?: emptyList()
                        for (offer in offers) {
                            val price = offer.pricingPhases.pricingPhaseList.firstOrNull()
                            rows.put(
                                JSONObject()
                                    .put("productId", details.productId)
                                    .put("basePlanId", offer.basePlanId)
                                    .put("offerToken", offer.offerToken)
                                    .put("displayPrice", price?.formattedPrice ?: "")
                                    .put("title", details.title)
                            )
                        }
                    }
                    out.put("products", rows)
                    deliver(requestId, out)
                }
            }
        }

        @JavascriptInterface
        fun purchase(requestId: String, productId: String, basePlanId: String, accountId: String) {
            activity.runOnUiThread {
                pendingCallback = requestId
                val details = productDetails[productId]
                if (details == null) {
                    deliver(requestId, JSONObject().put("ok", false).put("error", "Load Play prices first."))
                    pendingCallback = null
                    return@runOnUiThread
                }
                val offer = details.subscriptionOfferDetails?.firstOrNull { it.basePlanId == basePlanId }
                    ?: details.subscriptionOfferDetails?.firstOrNull()
                if (offer == null) {
                    deliver(requestId, JSONObject().put("ok", false).put("error", "That Play base plan is missing."))
                    pendingCallback = null
                    return@runOnUiThread
                }
                val productParams = BillingFlowParams.ProductDetailsParams.newBuilder()
                    .setProductDetails(details)
                    .setOfferToken(offer.offerToken)
                    .build()
                val flow = BillingFlowParams.newBuilder()
                    .setProductDetailsParamsList(listOf(productParams))
                    .setObfuscatedAccountId(accountId.take(64))
                    .build()
                val launched = client.launchBillingFlow(activity, flow)
                if (launched.responseCode != BillingClient.BillingResponseCode.OK) {
                    deliver(
                        requestId,
                        JSONObject().put("ok", false).put("error", launched.debugMessage ?: "Could not start Play Billing.")
                    )
                    pendingCallback = null
                }
            }
        }

        @JavascriptInterface
        fun restore(requestId: String) {
            ensureReady {
                val params = QueryPurchasesParams.newBuilder()
                    .setProductType(BillingClient.ProductType.SUBS)
                    .build()
                client.queryPurchasesAsync(params) { result, purchases ->
                    val out = JSONObject()
                    out.put("ok", result.responseCode == BillingClient.BillingResponseCode.OK)
                    out.put("purchases", purchasesJson(purchases))
                    deliver(requestId, out)
                }
            }
        }

        @JavascriptInterface
        fun manageUrl(productId: String): String {
            val pkg = activity.packageName
            return if (productId.isNotBlank()) {
                "https://play.google.com/store/account/subscriptions?sku=$productId&package=$pkg"
            } else {
                "https://play.google.com/store/account/subscriptions?package=$pkg"
            }
        }
    }

    override fun onPurchasesUpdated(result: BillingResult, purchases: MutableList<Purchase>?) {
        val requestId = pendingCallback ?: return
        pendingCallback = null
        if (result.responseCode == BillingClient.BillingResponseCode.USER_CANCELED) {
            deliver(requestId, JSONObject().put("ok", false).put("cancelled", true).put("error", "cancelled"))
            return
        }
        if (result.responseCode != BillingClient.BillingResponseCode.OK || purchases.isNullOrEmpty()) {
            deliver(
                requestId,
                JSONObject().put("ok", false).put("error", result.debugMessage ?: "Purchase did not complete.")
            )
            return
        }
        for (purchase in purchases) {
            acknowledgeIfNeeded(purchase)
        }
        deliver(requestId, JSONObject().put("ok", true).put("purchases", purchasesJson(purchases)))
    }

    private fun acknowledgeIfNeeded(purchase: Purchase) {
        if (purchase.purchaseState != Purchase.PurchaseState.PURCHASED || purchase.isAcknowledged) return
        val params = AcknowledgePurchaseParams.newBuilder().setPurchaseToken(purchase.purchaseToken).build()
        client.acknowledgePurchase(params) { }
    }

    private fun purchasesJson(purchases: List<Purchase>?): JSONArray {
        val rows = JSONArray()
        for (purchase in purchases ?: emptyList()) {
            val productId = purchase.products.firstOrNull() ?: ""
            rows.put(
                JSONObject()
                    .put("purchaseToken", purchase.purchaseToken)
                    .put("productId", productId)
                    .put("acknowledged", purchase.isAcknowledged)
            )
        }
        return rows
    }

    private fun ensureReady(block: () -> Unit) {
        if (client.isReady) {
            block()
            return
        }
        client.startConnection(object : BillingClientStateListener {
            override fun onBillingSetupFinished(result: BillingResult) {
                if (result.responseCode == BillingClient.BillingResponseCode.OK) block()
            }
            override fun onBillingServiceDisconnected() {}
        })
    }

    private fun deliver(requestId: String, payload: JSONObject) {
        val webView = webViewProvider() ?: return
        val js = "window.__goTaxPlayBillingResult && window.__goTaxPlayBillingResult(" +
            JSONObject.quote(requestId) + "," + payload.toString() + ");"
        webView.post { webView.evaluateJavascript(js, null) }
    }
}
