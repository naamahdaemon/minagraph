package com.minagraph.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Build;
import android.util.Log;

import com.google.firebase.FirebaseApp;
import com.google.firebase.messaging.FirebaseMessaging;
import com.google.firebase.messaging.FirebaseMessagingService;
import com.google.firebase.messaging.RemoteMessage;

import org.json.JSONObject;

import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

public class MinagraphMessagingService extends FirebaseMessagingService {
    private static final String CHANNEL = "minagraph_alerts";
    private static final ExecutorService REGISTRATIONS = Executors.newSingleThreadExecutor();

    static SharedPreferences preferences(Context context) {
        return context.getSharedPreferences("native_push", Context.MODE_PRIVATE);
    }

    static synchronized String installationId(Context context) {
        SharedPreferences store = preferences(context);
        String id = store.getString("installation_id", null);
        if (id == null) {
            id = UUID.randomUUID().toString();
            store.edit().putString("installation_id", id).apply();
        }
        return id;
    }

    static boolean canRegister(Context context) {
        return !context.getString(R.string.fcm_registration_key).isEmpty()
                && !FirebaseApp.getApps(context).isEmpty();
    }

    static void refreshRegistration(Context context) {
        Context app = context.getApplicationContext();
        if (!canRegister(app) || !preferences(app).contains("user_id")
                || !app.getSystemService(NotificationManager.class).areNotificationsEnabled()) return;
        FirebaseMessaging.getInstance().setAutoInitEnabled(true);
        FirebaseMessaging.getInstance().getToken().addOnSuccessListener(token -> register(app, token));
    }

    @Override
    public void onNewToken(String token) {
        register(getApplicationContext(), token);
    }

    private static void register(Context context, String token) {
        REGISTRATIONS.execute(() -> {
            String userId = preferences(context).getString("user_id", null);
            if (userId == null || !canRegister(context)
                    || !context.getSystemService(NotificationManager.class).areNotificationsEnabled()) return;
            HttpURLConnection connection = null;
            try {
                JSONObject payload = new JSONObject()
                        .put("userId", userId)
                        .put("installationId", installationId(context))
                        .put("fcmToken", token);
                connection = (HttpURLConnection) new URL(
                        "https://akirion.com:4665/api/store-android-fcm-token").openConnection();
                connection.setRequestMethod("POST");
                connection.setConnectTimeout(10000);
                connection.setReadTimeout(10000);
                connection.setInstanceFollowRedirects(false);
                connection.setRequestProperty("Content-Type", "application/json");
                connection.setRequestProperty("x-api-key", context.getString(R.string.fcm_registration_key));
                connection.setDoOutput(true);
                try (java.io.OutputStream output = connection.getOutputStream()) {
                    output.write(payload.toString().getBytes(StandardCharsets.UTF_8));
                }
                int status = connection.getResponseCode();
                if (status != 200) Log.w("MinagraphFCM", "Registration HTTP status " + status);
            } catch (Exception error) {
                Log.w("MinagraphFCM", "Registration failed: " + error.getClass().getSimpleName());
            } finally {
                if (connection != null) connection.disconnect();
            }
        });
    }

    @Override
    public void onMessageReceived(RemoteMessage message) {
        NotificationManager manager = getSystemService(NotificationManager.class);
        Map<String, String> data = message.getData();
        String title = data.get("title");
        String id = data.get("message_id");
        if (title == null || id == null || !manager.areNotificationsEnabled()) return;

        Notification.Builder builder;
        if (Build.VERSION.SDK_INT >= 26) {
            manager.createNotificationChannel(new NotificationChannel(
                    CHANNEL, "MinaGraph alerts", NotificationManager.IMPORTANCE_DEFAULT));
            builder = new Notification.Builder(this, CHANNEL);
        } else {
            builder = new Notification.Builder(this);
        }
        String chain = data.get("chain");
        Intent launch = new Intent(this, MinagraphLauncherActivity.class)
                .setAction(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER);
        PendingIntent open = PendingIntent.getActivity(this, 0, launch, PendingIntent.FLAG_IMMUTABLE);
        builder.setSmallIcon(R.drawable.ic_push_notification)
                .setContentTitle(title)
                .setContentText(data.get("body"))
                .setContentIntent(open)
                .setOnlyAlertOnce(true)
                .setAutoCancel(true);

        if (chain != null && !chain.isEmpty()) {
            String[] fields = {"sender", "receiver", "creatorAccount", "coinbaseReceiverAccount", "address"};
            String[] labels = {"Sender", "Receiver", "BP", "Coinbase", "Show Graph"};
            Set<String> addresses = new HashSet<>();
            for (int i = 0; i < fields.length && addresses.size() < 3; i++) {
                String address = data.get(fields[i]);
                if (address != null && !address.isEmpty() && addresses.add(address)) {
                    builder.addAction(new Notification.Action.Builder(
                            null, labels[i], openGraph(chain, address)).build());
                }
            }
        }
        manager.notify(id, 1, builder.build());
    }

    private PendingIntent openGraph(String chain, String address) {
        Uri url = Uri.parse("https://webapp.minagraph.com/").buildUpon()
                .appendQueryParameter("chain", chain)
                .appendQueryParameter("address", address)
                .build();
        Intent launch = new Intent(this, MinagraphLauncherActivity.class)
                .setAction(Intent.ACTION_VIEW).setData(url);
        return PendingIntent.getActivity(this, 0, launch, PendingIntent.FLAG_IMMUTABLE);
    }
}
