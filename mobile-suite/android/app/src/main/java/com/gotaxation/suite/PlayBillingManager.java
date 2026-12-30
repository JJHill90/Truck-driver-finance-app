package com.gotaxation.suite;

import android.app.Activity;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import com.android.billingclient.api.AcknowledgePurchaseParams;
import com.android.billingclient.api.BillingClient;
import com.android.billingclient.api.BillingClientStateListener;
import com.android.billingclient.api.BillingFlowParams;
import com.android.billingclient.api.BillingResult;
import com.android.billingclient.api.PendingPurchasesParams;
import com.android.billingclient.api.ProductDetails;
import com.android.billingclient.api.Purchase;
import com.android.billingclient.api.PurchasesUpdatedListener;
import com.android.billingclient.api.QueryProductDetailsParams;
import com.android.billingclient.api.QueryPurchasesParams;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.json.JSONArray;
import org.json.JSONObject;

/** Google Play Billing bridge for the Suite WebView. Stripe stays blocked. */
public class PlayBillingManager implements PurchasesUpdatedListener {
    private final Activity activity;
    private final WebViewHolder webViewHolder;
    private final Map<String, ProductDetails> productDetails = new HashMap<>();
    private String pendingCallback;
    private final BillingClient client;

    public interface WebViewHolder {
        WebView get();
    }

    public PlayBillingManager(Activity activity, WebViewHolder webViewHolder) {
        this.activity = activity;
        this.webViewHolder = webViewHolder;
        this.client = BillingClient.newBuilder(activity)
            .setListener(this)
            .enablePendingPurchases(
                PendingPurchasesParams.newBuilder().enableOneTimeProducts().build()
            )
            .enableAutoServiceReconnection()
            .build();
    }

    public void start() {
        if (client.isReady()) return;
        client.startConnection(new BillingClientStateListener() {
            @Override
            public void onBillingSetupFinished(BillingResult result) {}

            @Override
            public void onBillingServiceDisconnected() {}
        });
    }

    public class JsBridge {
        @JavascriptInterface
        public boolean available() {
            return true;
        }

        @JavascriptInterface
        public void queryProducts(String requestId, String productIdsJson) {
            ensureReady(() -> {
                try {
                    JSONArray ids = new JSONArray(productIdsJson);
                    List<QueryProductDetailsParams.Product> products = new ArrayList<>();
                    for (int i = 0; i < ids.length(); i++) {
                        products.add(
                            QueryProductDetailsParams.Product.newBuilder()
                                .setProductId(ids.getString(i))
                                .setProductType(BillingClient.ProductType.SUBS)
                                .build()
                        );
                    }
                    QueryProductDetailsParams params = QueryProductDetailsParams.newBuilder()
                        .setProductList(products)
                        .build();
                    client.queryProductDetailsAsync(params, (result, detailsResult) -> {
                        JSONObject out = new JSONObject();
                        JSONArray rows = new JSONArray();
                        try {
                            out.put("ok", result.getResponseCode() == BillingClient.BillingResponseCode.OK);
                            List<ProductDetails> list = detailsResult.getProductDetailsList();
                            if (list != null) {
                                for (ProductDetails details : list) {
                                    productDetails.put(details.getProductId(), details);
                                    List<ProductDetails.SubscriptionOfferDetails> offers =
                                        details.getSubscriptionOfferDetails();
                                    if (offers == null) continue;
                                    for (ProductDetails.SubscriptionOfferDetails offer : offers) {
                                        String price = "";
                                        if (offer.getPricingPhases() != null
                                            && !offer.getPricingPhases().getPricingPhaseList().isEmpty()) {
                                            price = offer.getPricingPhases().getPricingPhaseList().get(0).getFormattedPrice();
                                        }
                                        rows.put(
                                            new JSONObject()
                                                .put("productId", details.getProductId())
                                                .put("basePlanId", offer.getBasePlanId())
                                                .put("offerToken", offer.getOfferToken())
                                                .put("displayPrice", price)
                                                .put("title", details.getTitle())
                                        );
                                    }
                                }
                            }
                            out.put("products", rows);
                        } catch (Exception ignored) {
                        }
                        deliver(requestId, out);
                    });
                } catch (Exception err) {
                    deliverError(requestId, err.getMessage());
                }
            });
        }

        @JavascriptInterface
        public void purchase(String requestId, String productId, String basePlanId, String accountId) {
            activity.runOnUiThread(() -> {
                pendingCallback = requestId;
                ProductDetails details = productDetails.get(productId);
                if (details == null) {
                    deliverError(requestId, "Load Play prices first.");
                    pendingCallback = null;
                    return;
                }
                ProductDetails.SubscriptionOfferDetails offer = null;
                List<ProductDetails.SubscriptionOfferDetails> offers = details.getSubscriptionOfferDetails();
                if (offers != null) {
                    for (ProductDetails.SubscriptionOfferDetails candidate : offers) {
                        if (basePlanId != null && basePlanId.equals(candidate.getBasePlanId())) {
                            offer = candidate;
                            break;
                        }
                    }
                    if (offer == null && !offers.isEmpty()) offer = offers.get(0);
                }
                if (offer == null) {
                    deliverError(requestId, "That Play base plan is missing.");
                    pendingCallback = null;
                    return;
                }
                BillingFlowParams.ProductDetailsParams productParams =
                    BillingFlowParams.ProductDetailsParams.newBuilder()
                        .setProductDetails(details)
                        .setOfferToken(offer.getOfferToken())
                        .build();
                String obfuscated = accountId == null ? "" : accountId;
                if (obfuscated.length() > 64) obfuscated = obfuscated.substring(0, 64);
                BillingFlowParams flow = BillingFlowParams.newBuilder()
                    .setProductDetailsParamsList(java.util.Collections.singletonList(productParams))
                    .setObfuscatedAccountId(obfuscated)
                    .build();
                BillingResult launched = client.launchBillingFlow(activity, flow);
                if (launched.getResponseCode() != BillingClient.BillingResponseCode.OK) {
                    deliverError(requestId, launched.getDebugMessage());
                    pendingCallback = null;
                }
            });
        }

        @JavascriptInterface
        public void restore(String requestId) {
            ensureReady(() -> {
                QueryPurchasesParams params = QueryPurchasesParams.newBuilder()
                    .setProductType(BillingClient.ProductType.SUBS)
                    .build();
                client.queryPurchasesAsync(params, (result, purchases) -> {
                    JSONObject out = new JSONObject();
                    try {
                        out.put("ok", result.getResponseCode() == BillingClient.BillingResponseCode.OK);
                        out.put("purchases", purchasesJson(purchases));
                    } catch (Exception ignored) {
                    }
                    deliver(requestId, out);
                });
            });
        }

        @JavascriptInterface
        public String manageUrl(String productId) {
            String pkg = activity.getPackageName();
            if (productId != null && !productId.isEmpty()) {
                return "https://play.google.com/store/account/subscriptions?sku=" + productId + "&package=" + pkg;
            }
            return "https://play.google.com/store/account/subscriptions?package=" + pkg;
        }
    }

    @Override
    public void onPurchasesUpdated(BillingResult result, List<Purchase> purchases) {
        String requestId = pendingCallback;
        pendingCallback = null;
        if (requestId == null) return;
        if (result.getResponseCode() == BillingClient.BillingResponseCode.USER_CANCELED) {
            try {
                deliver(requestId, new JSONObject().put("ok", false).put("cancelled", true).put("error", "cancelled"));
            } catch (Exception ignored) {
            }
            return;
        }
        if (result.getResponseCode() != BillingClient.BillingResponseCode.OK || purchases == null || purchases.isEmpty()) {
            deliverError(requestId, result.getDebugMessage());
            return;
        }
        for (Purchase purchase : purchases) {
            acknowledgeIfNeeded(purchase);
        }
        try {
            deliver(requestId, new JSONObject().put("ok", true).put("purchases", purchasesJson(purchases)));
        } catch (Exception ignored) {
        }
    }

    private void acknowledgeIfNeeded(Purchase purchase) {
        if (purchase.getPurchaseState() != Purchase.PurchaseState.PURCHASED || purchase.isAcknowledged()) return;
        AcknowledgePurchaseParams params = AcknowledgePurchaseParams.newBuilder()
            .setPurchaseToken(purchase.getPurchaseToken())
            .build();
        client.acknowledgePurchase(params, billingResult -> {});
    }

    private JSONArray purchasesJson(List<Purchase> purchases) {
        JSONArray rows = new JSONArray();
        if (purchases == null) return rows;
        for (Purchase purchase : purchases) {
            try {
                String productId = purchase.getProducts().isEmpty() ? "" : purchase.getProducts().get(0);
                rows.put(
                    new JSONObject()
                        .put("purchaseToken", purchase.getPurchaseToken())
                        .put("productId", productId)
                        .put("acknowledged", purchase.isAcknowledged())
                );
            } catch (Exception ignored) {
            }
        }
        return rows;
    }

    private void ensureReady(Runnable block) {
        if (client.isReady()) {
            block.run();
            return;
        }
        client.startConnection(new BillingClientStateListener() {
            @Override
            public void onBillingSetupFinished(BillingResult result) {
                if (result.getResponseCode() == BillingClient.BillingResponseCode.OK) block.run();
            }

            @Override
            public void onBillingServiceDisconnected() {}
        });
    }

    private void deliverError(String requestId, String message) {
        try {
            deliver(requestId, new JSONObject().put("ok", false).put("error", message == null ? "Play Billing failed." : message));
        } catch (Exception ignored) {
        }
    }

    private void deliver(String requestId, JSONObject payload) {
        WebView webView = webViewHolder.get();
        if (webView == null) return;
        String js = "window.__goTaxPlayBillingResult && window.__goTaxPlayBillingResult("
            + JSONObject.quote(requestId) + "," + payload.toString() + ");";
        webView.post(() -> webView.evaluateJavascript(js, null));
    }
}
